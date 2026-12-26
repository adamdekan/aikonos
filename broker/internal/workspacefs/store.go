// Package workspacefs is the user-facing file manager over the per-user
// workspace (Root/<tenant>/<user>/) — the same dir the Tool Proxy writes docs to
// and the workspace.read/doc.read tools read from. It backs the browser file
// explorer: an authenticated user listing/reading/uploading/deleting files in
// their OWN workspace. Files uploaded here are visible to that user's agents with
// no further change.
//
// Path safety mirrors broker/internal/toolproxy (safeJoin + sanitizeSeg): tenant
// and user segments are sanitised; the relative path may not be absolute, may not
// escape the user dir via "..", and may not touch the reserved "config/" subtree
// (the connector reference file lives there).
package workspacefs

import (
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"github.com/adamdekan/aikonos/broker/internal/workspacepath"
)

// MaxFileBytes caps a single uploaded/read file. Unary gRPC bytes fields make
// large files impractical (see the broker's raised message-size limit); bigger
// files want streaming/object-store upload (a follow-up).
const MaxFileBytes = 10 << 20 // 10 MiB

// Per-(tenant,user) workspace quota defaults (F33). Every tenant shares one
// workspace volume, so the per-file cap alone lets one member fill it for
// everyone. SetQuota overrides them (broker config workspace.quota_*).
const (
	DefaultQuotaBytes   = 2 << 30 // 2 GiB
	DefaultQuotaEntries = 20000
)

// stagingPrefix starts every skill-transfer staging segment: a pseudo-user
// segment a transfer snapshot is copied into (personalskill.Snapshot).
const stagingPrefix = "xfer-"

// StagingSeg names a fresh staging segment for a snapshot taken from owner's
// workspace. As a pseudo-user it would get an empty quota of its own on every
// transfer, so the name carries the owner's tag (F33): the owner's dir and all
// of their staging segments share one quota (see quotaPool).
func StagingSeg(owner string) string {
	return stagingPrefix + ownerTag(sanitizeSeg(owner)) + "-" + uuid.NewString()
}

// ownerTag is the 16-hex-digit tag of a user dir name (the owner's
// sanitizeSeg form), so quotaPool can find the owner's dir from a staging
// segment's tag by hashing the tenant dir's entries.
func ownerTag(dirName string) string {
	sum := sha256.Sum256([]byte(dirName))
	return hex.EncodeToString(sum[:8])
}

// stagingOwnerTag returns the owner tag of a StagingSeg segment, and false
// for every other user segment (an untagged pre-F33 "xfer-<uuid>" included).
func stagingOwnerTag(user string) (string, bool) {
	rest, ok := strings.CutPrefix(user, stagingPrefix)
	if !ok || len(rest) < 17 || rest[16] != '-' {
		return "", false
	}
	if _, err := hex.DecodeString(rest[:16]); err != nil {
		return "", false
	}
	return rest[:16], true
}

// MaxListEntries caps one ListDir result, raised to the entry quota when that
// is larger: a workspace within its quota always lists in full (every caller
// but the list RPC treats a truncated listing as an error). Past the cap
// ListDir returns the first entries together with ErrListTruncated.
const MaxListEntries = 5000

// Sentinel errors let the RPC layer map to gRPC codes: ErrInvalidPath/ErrTooLarge
// → InvalidArgument, a missing file (fs.ErrNotExist) → NotFound, ErrExists →
// AlreadyExists, ErrNotEmpty → FailedPrecondition, ErrUnavailable →
// Unavailable, ErrReconnectRequired → FailedPrecondition, ErrForbidden →
// PermissionDenied, ErrQuota → ResourceExhausted, else Internal.
var (
	ErrInvalidPath = errors.New("workspacefs: invalid path")
	ErrTooLarge    = errors.New("workspacefs: file too large")
	ErrExists      = errors.New("workspacefs: path already exists")
	ErrNotEmpty    = errors.New("workspacefs: directory is not empty")

	// ErrQuota is returned by Write/Mkdir when the change would take the
	// user's workspace past its byte or entry quota.
	ErrQuota = errors.New("workspacefs: workspace quota exceeded")

	// ErrListTruncated is returned by ListDir, alongside the entries up to
	// its cap, when the listing was cut short. A caller that
	// can show a partial listing checks for it; every other caller sees an
	// error and fails closed.
	ErrListTruncated = errors.New("workspacefs: listing truncated")

	// ErrIntegrityMismatch is returned by ReadVerified when a session record's
	// on-disk content no longer matches its HMAC sidecar (CP4.2). The message
	// text is grep-stable — the RPC layer maps it verbatim into a
	// FailedPrecondition status, and ops tooling may grep logs for it.
	ErrIntegrityMismatch = errors.New("workspacefs: session integrity check failed")

	// ErrUnavailable is returned by a Backend (Router, CP5's onedrivefs.Store)
	// when the remote backend or a preference lookup can't be reached right
	// now — fails loud rather than silently falling back to the local store.
	ErrUnavailable = errors.New("workspacefs: backend temporarily unavailable")

	// ErrReconnectRequired signals a dead/rotten remote-backend credential
	// (CP5's OBO refresh token). The "reconnect_needed" substring is
	// grep-stable — ops tooling and (later) the webui's reconnect banner key
	// off it, so any wrapping must preserve the message verbatim.
	ErrReconnectRequired = errors.New("workspacefs: reconnect_needed, remote backend credential is stale")

	// ErrForbidden is returned by a Backend (CP5's onedrivefs.Store) when the
	// remote backend rejects a call as a permissions error (e.g. a 403 from
	// Graph) — wrapped and never conflated with ErrUnavailable, since a
	// permissions denial is not a transient/retryable condition.
	ErrForbidden = errors.New("workspacefs: forbidden")
)

// reservedTop is the set of top-level path segments the explorer hides and
// refuses to mutate — internal platform state, not user documents.
var reservedTop = map[string]bool{"config": true}

// sigSuffix is appended to a session record's path to name its HMAC sidecar
// (CP4.2): ".agent/Sessions/<id>.json" -> ".agent/Sessions/<id>.json.sig".
const sigSuffix = ".sig"

// SessionsDirPrefix is the workspace-relative directory whose writes get an
// HMAC-SHA256 integrity sidecar (CP4.2) — session records persisted by the
// broker scheduler (scheduler.go) and by the webui via the generic
// UploadWorkspaceFile/ReadWorkspaceFile/MoveWorkspaceFile RPCs
// (broker/internal/broker/files.go).
//
// Session-ness is decided EXCLUSIVELY from the resolved (Join-cleaned)
// absolute path — see resolveSession — never from the caller's raw rel
// string. A first cut of this feature exported an IsSessionRecordPath(rel
// string) helper that raw-prefix-tested the caller's string before it was
// resolved; "./.agent/Sessions/x.json" or "a/../.agent/Sessions/x.json"
// resolve into the real Sessions directory (filepath.Join collapses both
// forms identically) but failed that raw check, so they were written
// unsigned and later read back as "legacy" with no sidecar to verify against
// — a live bypass of the integrity guarantee. Centralizing the check inside
// Write/Read/Move at the resolved-path layer (this file) closes that class of
// bug structurally: any current or future Store operation that lands inside
// SessionsDirPrefix is signed/verified, regardless of how the caller spelled
// the path.
const SessionsDirPrefix = ".agent/Sessions/"

// sessionsDir is SessionsDirPrefix without its trailing slash — the directory
// itself, as opposed to something below it.
const sessionsDir = ".agent/Sessions"

// agentDir is the top-level server-maintained subtree SessionsDirPrefix lives
// under.
const agentDir = ".agent"

// guardClean normalizes rel for the two exported predicates below, by calling
// the Store's OWN resolver rather than re-deriving normalization. This is the
// point, not an implementation detail: an earlier cut cleaned with
// path.Clean(filepath.ToSlash(rel)) while CleanRel trims leading whitespace
// FIRST, so " .agent/Memory/x.md" read as "not under .agent/" to the guard and
// as ".agent/Memory/x.md" to the resolver that then wrote it — two independent
// normalizations of one string is the bug, and one source is the fix.
//
// A CleanRel error reports "not under": the Store refuses those paths outright,
// so the guard has nothing left to protect and need not double-report.
func guardClean(rel string) (string, bool) {
	clean, err := CleanRel(rel)
	if err != nil {
		return "", false
	}
	return filepath.ToSlash(clean), true
}

// UnderAgentDir reports whether rel targets .agent/ or anything below it — the
// server-maintained tree (memory bundles, Sessions). Exported because two
// independent boundaries gate on it with different policies: the toolproxy seam
// refuses all of it, the user-facing file RPCs refuse it except Sessions.
//
// Matched case-insensitively, like router.go's isReserved: this is the BLOCK
// side of the gate, so over-matching only ever refuses more. On a
// case-insensitive mount ".AGENT/Memory/x.md" resolves into the real bundle,
// and a case-sensitive predicate would wave it through. UnderSessionsDir is
// deliberately NOT casefolded — see there.
func UnderAgentDir(rel string) bool {
	clean, ok := guardClean(rel)
	if !ok {
		return false
	}
	clean = strings.ToLower(clean)
	return clean == agentDir || strings.HasPrefix(clean, agentDir+"/")
}

// UnderSessionsDir reports whether rel targets .agent/Sessions/ or anything
// below it. Normalized via guardClean, for the same reason as UnderAgentDir.
//
// Case-SENSITIVE, unlike UnderAgentDir: this is the ALLOW side (it carves the
// signed Sessions tree out of the .agent/ block), and it must not admit more
// than resolveSession's own case-sensitive prefix test signs. Casefolding here
// would let ".agent/sessions/x.json" past the block and then leave it unsigned.
func UnderSessionsDir(rel string) bool {
	clean, ok := guardClean(rel)
	if !ok {
		return false
	}
	return clean == sessionsDir || strings.HasPrefix(clean, SessionsDirPrefix)
}

// resolveSession resolves rel exactly as every other Store operation does
// (resolve(): Join-clean, traversal/reserved-segment rejection) and reports
// whether the RESOLVED path falls under SessionsDirPrefix. See the
// SessionsDirPrefix doc comment for why this must run on the resolved path,
// not the raw rel string.
func (s *Store) resolveSession(tenant, user, rel string) (clean string, isSession bool, err error) {
	clean, err = s.resolve(tenant, user, rel)
	if err != nil {
		return "", false, err
	}
	base := s.userDir(tenant, user)
	relClean, rerr := filepath.Rel(base, clean)
	if rerr != nil {
		return clean, false, nil
	}
	return clean, strings.HasPrefix(filepath.ToSlash(relClean), SessionsDirPrefix), nil
}

// FileInfo is one file in the user's workspace. Path is relative to the user dir
// (forward slashes), so subfolders appear as "reports/q1.csv".
type FileInfo struct {
	Path    string
	Size    int64
	ModTime time.Time
	IsDir   bool
}

// Store serves a user's workspace files under a root. An empty root disables it.
type Store struct {
	root string

	// mu guards locks (the map itself); locks holds one *sync.Mutex per
	// sanitized (tenant,user) pair, serializing that user's check-then-act
	// mutations (Move/Mkdir/Delete) so a stat and the act it gates can't be
	// interleaved by a concurrent call for the same user. Per-process locking
	// is sound here because deployment enforces exactly one broker process
	// (see cmd/broker/singleton.go's advisory-lock singleton) — there is
	// never a second process racing this one against the same workspace.
	mu    sync.Mutex
	locks map[string]*sync.Mutex

	// sessionKey is the HMAC-SHA256 key (CP4.2) used by Write/Read/Move to
	// sign/verify session-record sidecars for any resolved path under
	// SessionsDirPrefix. nil/empty disables signing entirely — Write skips the
	// sidecar and Read/ReadVerified have nothing to verify against, mirroring
	// the audit emitter's pre-existing "empty key == unsigned" degraded
	// posture (broker/internal/audit/signing_key.go).
	sessionKey []byte

	// allowUnsignedSessions is the F40 migration switch: when false (the
	// default) a session record with no sidecar, a pre-path-binding sidecar,
	// or no key to check it with fails ErrIntegrityMismatch, and a session
	// write with no key is refused. Set it only to read sessions written
	// before path binding, until they have been re-saved.
	allowUnsignedSessions bool

	// quotaBytes/quotaEntries bound one (tenant,user) workspace; ≤0 turns
	// that dimension off. See DefaultQuotaBytes.
	quotaBytes   int64
	quotaEntries int
}

func New(root string) *Store {
	return &Store{
		root:         root,
		locks:        make(map[string]*sync.Mutex),
		quotaBytes:   DefaultQuotaBytes,
		quotaEntries: DefaultQuotaEntries,
	}
}

func (s *Store) Enabled() bool { return s.root != "" }

// SetQuota overrides the per-(tenant,user) byte and entry quota (F33). A
// value ≤0 turns that dimension off. Not safe to call concurrently with
// Write/Mkdir.
func (s *Store) SetQuota(bytes int64, entries int) {
	s.quotaBytes, s.quotaEntries = bytes, entries
}

// SetAllowUnsignedSessions turns the F40 migration switch on or off; see
// allowUnsignedSessions. Not safe to call concurrently with Read/Write.
func (s *Store) SetAllowUnsignedSessions(allow bool) { s.allowUnsignedSessions = allow }

// SetSessionSigningKey installs the HMAC key used by Write/Read/ReadVerified/
// Move for session-record sidecars. Called once at startup
// (broker/cmd/broker/main.go, resolveWorkspaceSessionKey) after both the
// north and south Store instances are constructed, so a session written by
// one gRPC surface verifies cleanly when read back through the other. Not
// safe to call concurrently with Write/Read/Move.
func (s *Store) SetSessionSigningKey(key []byte) { s.sessionKey = key }

// signingEnabled reports whether a non-empty key is installed.
func (s *Store) signingEnabled() bool { return len(s.sessionKey) > 0 }

// sign MACs a session record bound to where it lives (F40): tenant, user and
// workspace-relative path, then the content. A sidecar copied next to another
// user's or another path's record no longer verifies there.
func (s *Store) sign(tenant, user, clean string, data []byte) string {
	rel, _ := filepath.Rel(s.userDir(tenant, user), clean)
	return s.signSegs(sanitizeSeg(tenant), sanitizeSeg(user), filepath.ToSlash(rel), data)
}

// signSegs is sign over the on-disk tenant and user dir names.
func (s *Store) signSegs(tenantSeg, userSeg, rel string, data []byte) string {
	mac := hmac.New(sha256.New, s.sessionKey)
	for _, part := range []string{tenantSeg, userSeg, rel} {
		mac.Write([]byte(part))
		mac.Write([]byte{0})
	}
	mac.Write(data)
	return hex.EncodeToString(mac.Sum(nil))
}

// ResignLegacySessions is the F40 migration: every session record whose
// sidecar is the pre-F40 content-only MAC under the current key gets a
// path-bound sidecar, so it still reads once allowUnsignedSessions is off. A
// record with no sidecar, or one matching neither MAC, is left as it is for
// the operator to review and counted in unverified. Idempotent; run before
// serving (it does not take the per-user locks).
func (s *Store) ResignLegacySessions() (resigned, unverified int, err error) {
	if s.root == "" || !s.signingEnabled() {
		return 0, 0, errors.New("workspacefs: re-signing sessions needs a workspace root and a session signing key")
	}
	root, err := filepath.EvalSymlinks(s.root)
	if err != nil {
		return 0, 0, err
	}
	dirs, _ := filepath.Glob(filepath.Join(root, "*", "*", filepath.FromSlash(sessionsDir)))
	for _, dir := range dirs {
		if real, rerr := filepath.EvalSymlinks(dir); rerr != nil || real != dir {
			continue // F44: never follow a planted symlink out of the user dir
		}
		userDir := filepath.Dir(filepath.Dir(dir))
		tenantSeg, userSeg := filepath.Base(filepath.Dir(userDir)), filepath.Base(userDir)
		err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
			if err != nil || d.IsDir() || strings.HasSuffix(path, sigSuffix) {
				return err
			}
			data, _, rerr := s.readAtClean(path)
			sig, _, serr := s.readAtClean(path + sigSuffix)
			rel, _ := filepath.Rel(userDir, path)
			bound := s.signSegs(tenantSeg, userSeg, filepath.ToSlash(rel), data)
			switch {
			case rerr != nil || serr != nil:
				unverified++
			case hmac.Equal(sig, []byte(bound)):
			case hmac.Equal(sig, []byte(s.signLegacy(data))):
				if werr := os.WriteFile(path+sigSuffix, []byte(bound), 0o640); werr != nil {
					return werr
				}
				resigned++
			default:
				unverified++
			}
			return nil
		})
		if err != nil {
			return resigned, unverified, err
		}
	}
	return resigned, unverified, nil
}

// signLegacy is the pre-F40 content-only MAC, accepted only while
// allowUnsignedSessions is set.
func (s *Store) signLegacy(data []byte) string {
	mac := hmac.New(sha256.New, s.sessionKey)
	mac.Write(data)
	return hex.EncodeToString(mac.Sum(nil))
}

// lockUser acquires the per-(tenant,user) mutex and returns the unlock func.
// Callers hold it around their full check-then-act sequence (stat, then
// create/rename/remove). Read paths (List/ListDir/Read) intentionally do not
// take this lock.
func (s *Store) lockUser(tenant, user string) func() {
	key := sanitizeSeg(tenant) + "/" + sanitizeSeg(user)
	s.mu.Lock()
	l, ok := s.locks[key]
	if !ok {
		l = &sync.Mutex{}
		s.locks[key] = l
	}
	s.mu.Unlock()
	l.Lock()
	return l.Unlock
}

// sanitizeSeg delegates to the one shared (tenant, user)→path rule; kept as a
// thin unexported wrapper so the existing test suite's direct references
// don't need to change.
func sanitizeSeg(seg string) string {
	return workspacepath.SanitizeSeg(seg)
}

func (s *Store) userDir(tenant, user string) string {
	return workspacepath.Dir(s.root, tenant, user)
}

// CleanRel validates and cleans a caller-supplied workspace-relative path in
// isolation — no tenant/user/root involved. It rejects an empty string, an
// absolute path, and any spelling that escapes its own root via ".."
// (including indirect ones like "reports/../../x" or "a/../.agent/x" — the
// escape/reserved-segment check always runs against this CLEANED form, never
// the caller's raw string; see SessionsDirPrefix's doc comment for the bug
// class that distinction closes). It does NOT reject the reserved "config/"
// subtree — resolve() layers that check on top for the Store, and
// router.go's reserved-first-segment routing does its own case-insensitive
// check on top too.
func CleanRel(rel string) (string, error) {
	rel = strings.TrimSpace(rel)
	if rel == "" {
		return "", fmt.Errorf("%w: path is required", ErrInvalidPath)
	}
	if filepath.IsAbs(rel) {
		return "", fmt.Errorf("%w: absolute paths are not permitted", ErrInvalidPath)
	}
	clean := filepath.Clean(rel)
	if clean == ".." || strings.HasPrefix(clean, ".."+string(os.PathSeparator)) {
		return "", fmt.Errorf("%w: path escapes the workspace", ErrInvalidPath)
	}
	return clean, nil
}

// firstSegment returns the first path segment of an already-CleanRel'd
// relative path (e.g. "reports/q1.csv" -> "reports"; "notes.txt" ->
// "notes.txt"; "." -> "", since "." denotes the root itself, not a segment).
func firstSegment(clean string) string {
	if clean == "." {
		return ""
	}
	if i := strings.IndexRune(clean, os.PathSeparator); i >= 0 {
		return clean[:i]
	}
	return clean
}

// isReservedTop reports whether a first path segment names a reservedTop
// subtree. Case-insensitive like router.go's isReserved (F43): on a
// case-insensitive mount "Config/" is the real config/ directory.
func isReservedTop(top string) bool { return reservedTop[strings.ToLower(top)] }

// resolve validates rel and returns its absolute path under the user dir. It
// rejects absolute paths, ".." escapes (both via CleanRel), the reserved
// "config/" subtree, and a path that a symlink carries out of the user dir.
func (s *Store) resolve(tenant, user, rel string) (string, error) {
	clean, err := CleanRel(rel)
	if err != nil {
		return "", err
	}
	if top := firstSegment(clean); isReservedTop(top) {
		return "", fmt.Errorf("%w: %q is reserved", ErrInvalidPath, top)
	}
	base := s.userDir(tenant, user)
	abs := filepath.Join(base, clean)
	if err := containedReal(base, abs); err != nil {
		return "", err
	}
	return abs, nil
}

// containedReal is the symlink half of resolve's containment (F44): the
// lexical check above cannot see a symlink, so the deepest part of abs that
// exists is resolved with EvalSymlinks and must still sit under base's own
// real path. Nothing under base existing yet passes trivially.
//
// ponytail: check-then-use, so a writer racing a symlink in between can still
// win; os.OpenRoot for every Store operation is the race-free upgrade.
func containedReal(base, abs string) error {
	p := abs
	for {
		if _, err := os.Lstat(p); err == nil {
			break
		}
		if p == base {
			return nil
		}
		parent := filepath.Dir(p)
		if parent == p {
			return nil
		}
		p = parent
	}
	real, err := filepath.EvalSymlinks(p)
	if err != nil {
		return fmt.Errorf("%w: path cannot be resolved", ErrInvalidPath)
	}
	baseReal, err := filepath.EvalSymlinks(base)
	if err != nil {
		return fmt.Errorf("%w: path cannot be resolved", ErrInvalidPath)
	}
	if real != baseReal && !strings.HasPrefix(real, baseReal+string(os.PathSeparator)) {
		return fmt.Errorf("%w: path leads outside the workspace", ErrInvalidPath)
	}
	return nil
}

// List walks the user dir and returns its files and directories (relative
// paths + sizes + mtimes), skipping the user-root entry itself and the
// reserved subtrees. A missing dir → empty.
func (s *Store) List(ctx context.Context, tenant, user string) ([]FileInfo, error) {
	return s.ListDir(ctx, tenant, user, "", true)
}

// ListDir lists the contents of dir within the user's workspace. dir=""
// (or ".") means the workspace root. When recursive is false, only dir's
// immediate children are returned (files + subdirectory entries); when
// true, the full subtree beneath dir is walked — same as List. dir is
// validated via resolve() (traversal/absolute rejection, "config/"
// exclusion, both as the scope target itself and as a descendant); a
// non-existent dir returns an empty slice with a nil error rather than an
// error, so callers can treat "not there yet" and "empty" identically. More
// entries than the list cap (see MaxListEntries) returns the first ones with
// ErrListTruncated.
func (s *Store) ListDir(ctx context.Context, tenant, user, dir string, recursive bool) ([]FileInfo, error) {
	base := s.userDir(tenant, user)
	walkRoot := base
	if dir != "" && dir != "." {
		clean, err := s.resolve(tenant, user, dir)
		if err != nil {
			return nil, err
		}
		walkRoot = clean
	}
	if info, err := os.Stat(walkRoot); err != nil || !info.IsDir() {
		if os.IsNotExist(err) {
			return nil, nil
		}
		if err == nil && !info.IsDir() {
			return nil, nil
		}
		return nil, fmt.Errorf("workspacefs: list: %w", err)
	}

	limit := max(MaxListEntries, s.quotaEntries)
	var out []FileInfo
	add := func(fi FileInfo) error {
		if len(out) >= limit {
			return ErrListTruncated // stops the walk; out keeps the first limit entries
		}
		out = append(out, fi)
		return nil
	}
	err := filepath.WalkDir(walkRoot, func(path string, d fs.DirEntry, err error) error {
		if err != nil {
			if os.IsNotExist(err) {
				return nil
			}
			return err
		}
		rel, rerr := filepath.Rel(base, path)
		if rerr != nil {
			return nil
		}
		relToRoot, rerr2 := filepath.Rel(walkRoot, path)
		if rerr2 != nil {
			return nil
		}
		if relToRoot == "." {
			// The scope directory itself (walkRoot, which is base when
			// dir=="" or "."): never emitted as an entry of its own listing.
			return nil
		}
		top := rel
		if i := strings.IndexRune(rel, os.PathSeparator); i >= 0 {
			top = rel[:i]
		}
		rootDepth := strings.Count(relToRoot, string(os.PathSeparator)) + 1
		if d.IsDir() {
			if isReservedTop(top) {
				return filepath.SkipDir
			}
			if !recursive && rootDepth > 1 {
				return filepath.SkipDir
			}
			var mod time.Time
			if info, ierr := d.Info(); ierr == nil {
				mod = info.ModTime()
			}
			return add(FileInfo{Path: filepath.ToSlash(rel), Size: 0, ModTime: mod, IsDir: true})
		}
		if isReservedTop(top) {
			return nil
		}
		if strings.HasSuffix(rel, sigSuffix) {
			// CP4.2 integrity sidecar: internal bookkeeping, never a user-facing
			// file — excluded from every listing mode exactly like config/.
			return nil
		}
		if !recursive && rootDepth > 1 {
			return nil
		}
		info, ierr := d.Info()
		var size int64
		var mod time.Time
		if ierr == nil {
			size = info.Size()
			mod = info.ModTime()
		}
		return add(FileInfo{Path: filepath.ToSlash(rel), Size: size, ModTime: mod})
	})
	if errors.Is(err, ErrListTruncated) {
		return out, ErrListTruncated
	}
	if err != nil {
		return nil, fmt.Errorf("workspacefs: list: %w", err)
	}
	return out, nil
}

// readAtClean is the raw read given an already-resolved absolute path — no
// resolve()/resolveSession() call, so it never recurses when Read's
// integrity check reads a "<clean>.sig" sidecar.
//
// Lstat, not Stat (F44): a symlink — even one pointing inside the workspace —
// is refused rather than followed, so only a regular file is ever read.
func (s *Store) readAtClean(clean string) ([]byte, time.Time, error) {
	info, err := os.Lstat(clean)
	if err != nil {
		return nil, time.Time{}, err
	}
	if info.IsDir() {
		return nil, time.Time{}, fmt.Errorf("%w: path is a directory", ErrInvalidPath)
	}
	if !info.Mode().IsRegular() {
		return nil, time.Time{}, fmt.Errorf("%w: not a regular file", ErrInvalidPath)
	}
	if info.Size() > MaxFileBytes {
		return nil, time.Time{}, fmt.Errorf("%w: read exceeds %d bytes", ErrTooLarge, int64(MaxFileBytes))
	}
	data, err := os.ReadFile(clean)
	if err != nil {
		return nil, time.Time{}, err
	}
	return data, info.ModTime(), nil
}

// readAndVerify is the single implementation behind both Read and
// ReadVerified. Session-ness (and therefore whether a sidecar is even
// consulted) is decided from the RESOLVED path via resolveSession — see its
// doc comment for why. CP4.2 investigation note: this is the sole
// server-side read that can seed downstream execution — the scheduler never
// resumes a run from a stored session file (each scheduled run builds a
// fresh prompt; see agent-gateway/src/scheduler/ticker.ts), so the only path
// by which a session record's bytes reach an LLM call is the webui
// downloading it here (ReadWorkspaceFile) and replaying it as /agui chat
// history into the gateway child (F62's PromptMessage.history).
//
//   - resolved path is not under SessionsDirPrefix: legacy=false, no sidecar
//     lookup at all — ordinary workspace files are never HMAC-checked.
//   - sidecar present and matches the path-bound MAC: legacy=false, err=nil.
//   - sidecar absent, no key to verify with, or only the pre-F40 content-only
//     MAC matches: ErrIntegrityMismatch (F40 fails closed) — unless the
//     allowUnsignedSessions migration switch is on, then legacy=true, err=nil.
//   - anything else: err=ErrIntegrityMismatch (fail loud).
func (s *Store) readAndVerify(tenant, user, rel string) (data []byte, modTime time.Time, legacy bool, err error) {
	clean, isSession, err := s.resolveSession(tenant, user, rel)
	if err != nil {
		return nil, time.Time{}, false, err
	}
	data, modTime, err = s.readAtClean(clean)
	if err != nil {
		return nil, time.Time{}, false, err
	}
	if !isSession || strings.HasSuffix(clean, sigSuffix) {
		return data, modTime, false, nil
	}
	sig, _, sigErr := s.readAtClean(clean + sigSuffix)
	switch {
	case sigErr == nil && s.signingEnabled() && hmac.Equal([]byte(s.sign(tenant, user, clean, data)), sig):
		return data, modTime, false, nil
	case !s.allowUnsignedSessions:
		return nil, time.Time{}, false, ErrIntegrityMismatch
	case sigErr != nil || !s.signingEnabled():
		// No sidecar, or no key to check one with: unverifiable legacy record.
		return data, modTime, true, nil
	case hmac.Equal([]byte(s.signLegacy(data)), sig):
		return data, modTime, true, nil
	default:
		return nil, time.Time{}, false, ErrIntegrityMismatch
	}
}

// Read returns a file's bytes (and mtime). Rejects directories and files over
// the cap. For a path resolving under SessionsDirPrefix, this also verifies
// the HMAC sidecar when one exists — see readAndVerify — and returns
// ErrIntegrityMismatch on a mismatch; it never silently returns tampered
// content.
func (s *Store) Read(ctx context.Context, tenant, user, rel string) ([]byte, time.Time, error) {
	data, modTime, _, err := s.readAndVerify(tenant, user, rel)
	return data, modTime, err
}

// ReadVerified is Read plus the legacy flag (true only while the
// allowUnsignedSessions migration switch is on, for a session record that
// could not be verified against a path-bound sidecar) — callers that want to
// log the migration-era case use this instead of Read.
func (s *Store) ReadVerified(ctx context.Context, tenant, user, rel string) (data []byte, modTime time.Time, legacy bool, err error) {
	return s.readAndVerify(tenant, user, rel)
}

// writeAtClean is the raw atomic write (temp + rename) given an
// already-resolved absolute path and the tenant/user needed to compute the
// returned FileInfo's workspace-relative Path. No resolve()/resolveSession()
// call, so it never recurses when Write's signing step writes a
// "<clean>.sig" sidecar.
func (s *Store) writeAtClean(tenant, user, clean string, data []byte) (FileInfo, error) {
	if err := os.MkdirAll(filepath.Dir(clean), 0o750); err != nil {
		return FileInfo{}, fmt.Errorf("workspacefs: mkdir: %w", err)
	}
	tmp, err := os.CreateTemp(filepath.Dir(clean), ".upload-*")
	if err != nil {
		return FileInfo{}, err
	}
	tmpName := tmp.Name()
	if _, err := tmp.Write(data); err != nil {
		tmp.Close()
		os.Remove(tmpName)
		return FileInfo{}, err
	}
	if err := tmp.Close(); err != nil {
		os.Remove(tmpName)
		return FileInfo{}, err
	}
	if err := os.Chmod(tmpName, 0o640); err != nil {
		os.Remove(tmpName)
		return FileInfo{}, err
	}
	if err := os.Rename(tmpName, clean); err != nil {
		os.Remove(tmpName)
		return FileInfo{}, err
	}
	base := s.userDir(tenant, user)
	relSlash, _ := filepath.Rel(base, clean)
	return FileInfo{Path: filepath.ToSlash(relSlash), Size: int64(len(data)), ModTime: time.Now().UTC()}, nil
}

// Write creates or overwrites a file atomically (temp + rename), enforcing
// the size cap and creating parent dirs. When the RESOLVED path falls under
// SessionsDirPrefix and a signing key is configured, it also (re)writes the
// "<rel>.sig" HMAC-SHA256 sidecar from the same content — every writer that
// goes through Write (files.go's UploadWorkspaceFile, scheduler.go's
// ReportScheduledRunResult, and any future one) gets this automatically; see
// the SessionsDirPrefix doc comment for why session-ness is decided from the
// resolved path rather than the caller's raw rel string. General workspace
// writes (resolved path outside SessionsDirPrefix) are never signed.
//
// A session write with no key is refused unless allowUnsignedSessions is on
// (it could never be read back), and a session sidecar itself is never
// writable through Write (F40). The write must also fit the user's quota.
func (s *Store) Write(ctx context.Context, tenant, user, rel string, data []byte) (FileInfo, error) {
	if int64(len(data)) > MaxFileBytes {
		return FileInfo{}, fmt.Errorf("%w: %d bytes", ErrTooLarge, int64(MaxFileBytes))
	}
	defer s.lockUser(tenant, user)()
	return s.writeLocked(tenant, user, rel, data)
}

// Update rewrites an existing file from its current content with no other
// write by the same user in between. change returns the new content, or nil to
// leave the file alone. A missing file is fs.ErrNotExist, never created. The
// read verifies and the write signs a session record, as Read and Write do.
func (s *Store) Update(ctx context.Context, tenant, user, rel string, change func([]byte) ([]byte, error)) error {
	defer s.lockUser(tenant, user)()
	data, _, _, err := s.readAndVerify(tenant, user, rel)
	if err != nil {
		return err
	}
	next, err := change(data)
	if err != nil || next == nil {
		return err
	}
	if int64(len(next)) > MaxFileBytes {
		return fmt.Errorf("%w: %d bytes", ErrTooLarge, int64(MaxFileBytes))
	}
	_, err = s.writeLocked(tenant, user, rel, next)
	return err
}

// writeLocked is Write past its size check. Caller holds lockUser.
func (s *Store) writeLocked(tenant, user, rel string, data []byte) (FileInfo, error) {
	clean, isSession, err := s.resolveSession(tenant, user, rel)
	if err != nil {
		return FileInfo{}, err
	}
	if isSession {
		if strings.HasSuffix(clean, sigSuffix) {
			return FileInfo{}, fmt.Errorf("%w: session signatures are server-maintained", ErrInvalidPath)
		}
		if !s.signingEnabled() && !s.allowUnsignedSessions {
			return FileInfo{}, fmt.Errorf("%w: session signing key is not configured", ErrUnavailable)
		}
	}
	if err := s.checkQuota(tenant, user, clean, int64(len(data))); err != nil {
		return FileInfo{}, err
	}
	info, err := s.writeAtClean(tenant, user, clean, data)
	if err != nil {
		return FileInfo{}, err
	}
	if isSession && s.signingEnabled() {
		if _, err := s.writeAtClean(tenant, user, clean+sigSuffix, []byte(s.sign(tenant, user, clean, data))); err != nil {
			return FileInfo{}, fmt.Errorf("workspacefs: session signature write failed: %w", err)
		}
	}
	return info, nil
}

// checkQuota refuses a change that would take (tenant, user) past its byte or
// entry quota (F33). size is the bytes the change writes at clean; an
// overwrite counts only its net growth, and every directory the change has to
// create counts as an entry. Caller holds lockUser.
//
// A user's quota covers their own dir plus their staging segments (see
// StagingSeg), whichever of them the write lands in.
//
// ponytail: walks the user dir on every Write/Mkdir — bounded by the entry
// quota itself; keep a per-user counter if write latency ever shows it.
func (s *Store) checkQuota(tenant, user, clean string, size int64) error {
	if s.quotaBytes <= 0 && s.quotaEntries <= 0 {
		return nil
	}
	base := s.userDir(tenant, user)
	tag, staging := stagingOwnerTag(user)
	if !staging {
		tag = ownerTag(filepath.Base(base))
	}
	dirs, err := quotaPool(filepath.Dir(base), tag)
	if err != nil {
		return fmt.Errorf("workspacefs: quota: %w", err)
	}
	var usedBytes int64
	usedEntries := 0
	for _, dir := range dirs {
		err := filepath.WalkDir(dir, func(path string, d fs.DirEntry, err error) error {
			if err != nil {
				if os.IsNotExist(err) {
					return nil
				}
				return err
			}
			if path == dir {
				return nil
			}
			usedEntries++
			if !d.IsDir() {
				if info, ierr := d.Info(); ierr == nil {
					usedBytes += info.Size()
				}
			}
			return nil
		})
		if err != nil {
			return fmt.Errorf("workspacefs: quota: %w", err)
		}
	}
	newEntries := 0
	if info, lerr := os.Lstat(clean); lerr == nil {
		if !info.IsDir() {
			size -= info.Size()
		}
	} else {
		for p := clean; p != base && p != filepath.Dir(p); p = filepath.Dir(p) {
			if _, err := os.Lstat(p); err == nil {
				break
			}
			newEntries++
		}
	}
	if s.quotaBytes > 0 && usedBytes+size > s.quotaBytes {
		return fmt.Errorf("%w: %d byte limit", ErrQuota, s.quotaBytes)
	}
	if s.quotaEntries > 0 && usedEntries+newEntries > s.quotaEntries {
		return fmt.Errorf("%w: %d entry limit", ErrQuota, s.quotaEntries)
	}
	return nil
}

// SweepStaging removes every transfer staging segment last modified before
// cutoff (F33). Past the transfer TTL nothing reads a segment any more —
// preview and accept refuse an expired envelope — yet one nobody answered
// would stay on the volume, charged to its sender, for good. Returns how many
// segments it removed.
func (s *Store) SweepStaging(cutoff time.Time) (int, error) {
	if s.root == "" {
		return 0, nil
	}
	tenants, err := os.ReadDir(s.root)
	if err != nil {
		if os.IsNotExist(err) {
			return 0, nil
		}
		return 0, err
	}
	removed := 0
	for _, t := range tenants {
		if !t.IsDir() {
			continue
		}
		tenantDir := filepath.Join(s.root, t.Name())
		segs, err := os.ReadDir(tenantDir)
		if err != nil {
			return removed, err
		}
		for _, seg := range segs {
			info, ierr := seg.Info()
			if ierr != nil || !seg.IsDir() || !isStagingSeg(seg.Name()) || !info.ModTime().Before(cutoff) {
				continue
			}
			if err := os.RemoveAll(filepath.Join(tenantDir, seg.Name())); err != nil {
				return removed, err
			}
			removed++
		}
	}
	return removed, nil
}

// isStagingSeg reports whether name is a staging segment: a StagingSeg name
// or a pre-F33 "xfer-<uuid>". A user dir that merely starts with "xfer-" is
// never one.
func isStagingSeg(name string) bool {
	rest, ok := strings.CutPrefix(name, stagingPrefix)
	if _, tagged := stagingOwnerTag(name); tagged {
		rest = rest[17:]
	}
	_, err := uuid.Parse(rest)
	return ok && len(rest) == 36 && err == nil
}

// quotaPool lists the dirs under tenantDir that share tag's quota: the
// owner's own dir (the one whose name hashes to tag) and every staging
// segment tagged with it.
func quotaPool(tenantDir, tag string) ([]string, error) {
	entries, err := os.ReadDir(tenantDir)
	if err != nil {
		if os.IsNotExist(err) {
			return nil, nil
		}
		return nil, err
	}
	var dirs []string
	for _, e := range entries {
		if e.IsDir() && (strings.HasPrefix(e.Name(), stagingPrefix+tag+"-") || ownerTag(e.Name()) == tag) {
			dirs = append(dirs, filepath.Join(tenantDir, e.Name()))
		}
	}
	return dirs, nil
}

// Delete removes a file, or an empty directory. A non-empty directory is
// rejected with ErrNotEmpty (no recursive delete — see spec out-of-scope).
// Deleting a session record drops its sidecar with it; the sidecar itself
// cannot be deleted on its own (F40).
func (s *Store) Delete(ctx context.Context, tenant, user, rel string) error {
	defer s.lockUser(tenant, user)()
	clean, isSession, err := s.resolveSession(tenant, user, rel)
	if err != nil {
		return err
	}
	if isSession && strings.HasSuffix(clean, sigSuffix) {
		return fmt.Errorf("%w: session signatures are server-maintained", ErrInvalidPath)
	}
	info, err := os.Lstat(clean)
	if err != nil {
		return err
	}
	if info.IsDir() {
		entries, rerr := os.ReadDir(clean)
		if rerr != nil {
			return rerr
		}
		if len(entries) > 0 {
			return fmt.Errorf("%w: %q is not empty", ErrNotEmpty, rel)
		}
		return os.Remove(clean)
	}
	if err := os.Remove(clean); err != nil {
		return err
	}
	if isSession {
		_ = os.Remove(clean + sigSuffix) // no-op when there is none; never leave an orphan
	}
	return nil
}

// Move renames/relocates a file or directory within the user's workspace.
// Both endpoints are resolved through the same path-traversal guard as every
// other mutation; the destination must not already exist (no clobber).
//
// CP4.2 (review fix #2): Move is a writer too — moving/renaming an ordinary
// file onto a path that resolves under SessionsDirPrefix must not silently
// produce an unsigned "session record" that later reads back as legacy. After
// a successful rename, any sidecar at the OLD location is dropped (never left
// stale behind), and a sidecar for the moved content is (re)computed at the
// NEW location whenever the destination resolves under SessionsDirPrefix and
// signing is enabled; otherwise any sidecar at the destination is removed so
// one can't linger for a path that is no longer (or never was) a session
// record. Directories are never signed (no single content blob to hash). A
// session record that fails readAndVerify is not moved at all (F40).
func (s *Store) Move(ctx context.Context, tenant, user, from, to string) (FileInfo, error) {
	defer s.lockUser(tenant, user)()
	fromClean, fromIsSession, err := s.resolveSession(tenant, user, from)
	if err != nil {
		return FileInfo{}, err
	}
	toClean, toIsSession, err := s.resolveSession(tenant, user, to)
	if err != nil {
		return FileInfo{}, err
	}
	if (fromIsSession && strings.HasSuffix(fromClean, sigSuffix)) || (toIsSession && strings.HasSuffix(toClean, sigSuffix)) {
		return FileInfo{}, fmt.Errorf("%w: session signatures are server-maintained", ErrInvalidPath)
	}
	if toIsSession && !s.signingEnabled() && !s.allowUnsignedSessions {
		return FileInfo{}, fmt.Errorf("%w: session signing key is not configured", ErrUnavailable)
	}
	fromInfo, err := os.Lstat(fromClean)
	if err != nil {
		return FileInfo{}, err
	}
	if fromInfo.IsDir() && (fromIsSession || toIsSession) {
		// Sidecars are bound to their record's path (F40), and a directory
		// move would carry them somewhere they no longer verify.
		return FileInfo{}, fmt.Errorf("%w: directories are not moved into, within or out of %s", ErrInvalidPath, sessionsDir)
	}
	if fromIsSession {
		// The destination is re-signed below, so a tampered record must not
		// move: that would launder it into a validly signed one.
		if _, _, _, err := s.readAndVerify(tenant, user, from); err != nil {
			return FileInfo{}, err
		}
	}
	if _, err := os.Lstat(toClean); err == nil {
		return FileInfo{}, fmt.Errorf("%w: %q", ErrExists, to)
	}
	if err := os.MkdirAll(filepath.Dir(toClean), 0o750); err != nil {
		return FileInfo{}, fmt.Errorf("workspacefs: mkdir: %w", err)
	}
	if err := os.Rename(fromClean, toClean); err != nil {
		return FileInfo{}, err
	}
	info, err := os.Lstat(toClean)
	if err != nil {
		return FileInfo{}, err
	}

	if !fromInfo.IsDir() {
		if fromIsSession {
			_ = os.Remove(fromClean + sigSuffix) // no-op if it never existed; never leave a stale sidecar at the old path
		}
		toSig := toClean + sigSuffix
		if toIsSession && s.signingEnabled() {
			data, _, rerr := s.readAtClean(toClean)
			if rerr != nil {
				return FileInfo{}, fmt.Errorf("workspacefs: read moved session file for signing: %w", rerr)
			}
			if werr := os.WriteFile(toSig, []byte(s.sign(tenant, user, toClean, data)), 0o640); werr != nil {
				return FileInfo{}, fmt.Errorf("workspacefs: session signature write failed: %w", werr)
			}
		} else {
			_ = os.Remove(toSig) // destination isn't a session path (or signing is disabled) — no sidecar belongs there
		}
	}

	base := s.userDir(tenant, user)
	relSlash, _ := filepath.Rel(base, toClean)
	return FileInfo{
		Path:    filepath.ToSlash(relSlash),
		Size:    info.Size(),
		ModTime: info.ModTime(),
		IsDir:   info.IsDir(),
	}, nil
}

// Mkdir creates a new (possibly nested) directory. Refuses to clobber an
// existing path, and every directory it creates counts against the quota.
func (s *Store) Mkdir(ctx context.Context, tenant, user, rel string) error {
	defer s.lockUser(tenant, user)()
	clean, err := s.resolve(tenant, user, rel)
	if err != nil {
		return err
	}
	if _, err := os.Lstat(clean); err == nil {
		return fmt.Errorf("%w: %q", ErrExists, rel)
	}
	if err := s.checkQuota(tenant, user, clean, 0); err != nil {
		return err
	}
	return os.MkdirAll(clean, 0o750)
}
