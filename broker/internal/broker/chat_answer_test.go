package broker

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
	"go.uber.org/zap"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/adamdekan/aikonos/broker/internal/auth"
	"github.com/adamdekan/aikonos/broker/internal/db"
	"github.com/adamdekan/aikonos/broker/internal/gatewaygrant"
	"github.com/adamdekan/aikonos/broker/internal/revocation"
	"github.com/adamdekan/aikonos/broker/internal/workspacefs"
	brokerv1 "github.com/adamdekan/aikonos/gen/go/broker/v1"
)

const testAnswer = `[{"role":"skills","skills":[]},{"role":"assistant","text":"42 <b>","tools":[],"error":null,"runId":"r1"}]`

type answerFixture struct {
	svc           *SandboxService
	north         *BrokerService
	ws            *workspacefs.Store
	aud           *capturingAudit
	session, turn string
}

func newAnswerFixture(t *testing.T) *answerFixture {
	t.Helper()
	f := &answerFixture{ws: sessionTestStore(t.TempDir()), aud: &capturingAudit{}, session: uuid.NewString(), turn: uuid.NewString()}
	f.svc = newGrantSouthSvc(f.aud)
	f.svc.deps.Workspace = WorkspaceDeps{Local: f.ws}
	f.north = NewBrokerService(Deps{Logger: zap.NewNop(), GatewayGrantKey: testGrantKey, GatewayGrantTTL: testGrantTTL})
	return f
}

func (f *answerFixture) path() string { return ".agent/Sessions/" + f.session + ".json" }

func (f *answerFixture) write(t *testing.T, user, messages string) {
	t.Helper()
	rec := `{"id":"` + f.session + `","title":"T","pinned":true,"extra":12345678901234567890,"updated_at":"2020-01-01T00:00:00.000Z","messages":` + messages + `}`
	if _, err := f.ws.Write(context.Background(), testTenantUUID, user, f.path(), []byte(rec)); err != nil {
		t.Fatal(err)
	}
}

func (f *answerFixture) read(t *testing.T, user string) map[string]any {
	t.Helper()
	raw, _, err := f.ws.Read(context.Background(), testTenantUUID, user, f.path())
	if err != nil {
		t.Fatal(err)
	}
	var rec map[string]any
	if err := json.Unmarshal(raw, &rec); err != nil {
		t.Fatal(err)
	}
	return rec
}

func (f *answerFixture) grant(t *testing.T, user string) string {
	t.Helper()
	resp, err := f.north.MintSessionGrant(ctxWithIdentity(testTenantUUID, user), &brokerv1.MintSessionGrantRequest{
		TenantId: testTenantUUID, SessionId: f.session, TurnId: f.turn,
	})
	if err != nil {
		t.Fatal(err)
	}
	return resp.AnswerGrant
}

func (f *answerFixture) save(grant, messages string) (bool, error) {
	resp, err := f.svc.SaveChatAnswer(gatewaySpiffeCtx(), &brokerv1.SaveChatAnswerRequest{
		TenantId: testTenantUUID, AnswerGrant: grant, Messages: []byte(messages),
	})
	return resp.GetSaved(), err
}

func messagesOf(t *testing.T, raw string) any {
	t.Helper()
	var v any
	if err := json.Unmarshal([]byte(raw), &v); err != nil {
		t.Fatal(err)
	}
	return v
}

// The open turn gets its answer in place of the partial one, once; the rest of
// the record, unknown fields included, stays.
func TestSaveChatAnswer_CompletesTheOpenTurnOnce(t *testing.T) {
	f := newAnswerFixture(t)
	earlier := `{"role":"user","text":"first"},{"role":"assistant","text":"one"}`
	f.write(t, "alice", `[`+earlier+`,{"role":"user","text":"second","open":"`+f.turn+`"},{"role":"assistant","text":"par"}]`)
	g := f.grant(t, "alice")

	if saved, err := f.save(g, testAnswer); err != nil || !saved {
		t.Fatalf("saved=%v err=%v", saved, err)
	}
	rec := f.read(t, "alice")
	want := messagesOf(t, `[`+earlier+`,{"role":"user","text":"second"},`+testAnswer[1:])
	if !reflect.DeepEqual(rec["messages"], want) {
		t.Fatalf("messages = %v\nwant %v", rec["messages"], want)
	}
	raw, _, _ := f.ws.Read(context.Background(), testTenantUUID, "alice", f.path())
	if rec["title"] != "T" || rec["pinned"] != true || !strings.Contains(string(raw), `"extra":12345678901234567890`) {
		t.Fatalf("other fields changed: %s", raw)
	}
	if rec["updated_at"] == "2020-01-01T00:00:00.000Z" {
		t.Fatal("updated_at not moved")
	}
	if n := len(f.aud.ofType(chatAnswerSavedEvent)); n != 1 {
		t.Fatalf("%d audit events, want 1", n)
	}

	if saved, err := f.save(g, `[{"role":"assistant","text":"again"}]`); err != nil || saved {
		t.Fatalf("second save: saved=%v err=%v, want nothing to do", saved, err)
	}
	if !reflect.DeepEqual(f.read(t, "alice")["messages"], want) {
		t.Fatal("second save changed the record")
	}
}

// Whatever the page did meanwhile wins: it wrote the answer itself, moved on to
// another message, or edited the turn away.
func TestSaveChatAnswer_LeavesATurnThatIsNotWaiting(t *testing.T) {
	for name, messages := range map[string]string{
		"answered":       `[{"role":"user","text":"q"},{"role":"assistant","text":"by the page"}]`,
		"newer message":  `[{"role":"user","text":"q"},{"role":"user","text":"q","open":"` + uuid.NewString() + `"}]`,
		"older console":  `[{"role":"user","text":"q","open":true}]`,
		"empty":          `[]`,
		"only assistant": `[{"role":"assistant","text":"hi"}]`,
	} {
		t.Run(name, func(t *testing.T) {
			f := newAnswerFixture(t)
			f.write(t, "alice", messages)
			if saved, err := f.save(f.grant(t, "alice"), testAnswer); err != nil || saved {
				t.Fatalf("saved=%v err=%v", saved, err)
			}
			if got := f.read(t, "alice")["messages"]; !reflect.DeepEqual(got, messagesOf(t, messages)) {
				t.Fatalf("record changed: %v", got)
			}
		})
	}
}

func TestSaveChatAnswer_DeletedSessionStaysDeleted(t *testing.T) {
	f := newAnswerFixture(t)
	if saved, err := f.save(f.grant(t, "alice"), testAnswer); err != nil || saved {
		t.Fatalf("saved=%v err=%v", saved, err)
	}
	if _, _, err := f.ws.Read(context.Background(), testTenantUUID, "alice", f.path()); !errors.Is(err, fs.ErrNotExist) {
		t.Fatalf("session file came back: %v", err)
	}
}

// The grant alone decides whose file, which session and which turn.
func TestSaveChatAnswer_GrantBindsOwnerSessionAndKind(t *testing.T) {
	f := newAnswerFixture(t)
	open := `[{"role":"user","text":"q","open":"` + f.turn + `"}]`
	f.write(t, "alice", open)

	if saved, err := f.save(f.grant(t, "mallory"), testAnswer); err != nil || saved {
		t.Fatalf("mallory's grant: saved=%v err=%v", saved, err)
	}
	for name, g := range map[string]string{"owner grant": mintTestGrant(t, testTenantUUID, "alice"), "none": "", "forged": f.grant(t, "alice") + "x"} {
		if _, err := f.save(g, testAnswer); status.Code(err) != codes.PermissionDenied {
			t.Errorf("%s: want PermissionDenied, got %v", name, err)
		}
	}
	g := f.grant(t, "alice")
	if _, err := f.svc.SaveChatAnswer(context.Background(), &brokerv1.SaveChatAnswerRequest{TenantId: testTenantUUID, AnswerGrant: g, Messages: []byte(testAnswer)}); err == nil {
		t.Error("a caller that is not the gateway was served")
	}
	rev := newFakeRevStore()
	rev.blocks["alice"] = db.UserBlock{}
	f.svc.deps.Revocation = revocation.New(rev)
	if _, err := f.save(g, testAnswer); status.Code(err) != codes.PermissionDenied {
		t.Errorf("blocked user: want PermissionDenied, got %v", err)
	}
	if got := f.read(t, "alice")["messages"]; !reflect.DeepEqual(got, messagesOf(t, open)) {
		t.Fatalf("a refused save changed the record: %v", got)
	}
}

// An answer grant outlives the session token, so it must open nothing else.
func TestAnswerGrant_RefusedEverywhereElse(t *testing.T) {
	f := newAnswerFixture(t)
	g := f.grant(t, "alice")
	ctx := gatewaySpiffeCtx()
	for name, call := range map[string]func() error{
		"south read": func() error {
			_, err := f.svc.ListUserSkills(ctx, &brokerv1.ListUserSkillsRequest{TenantId: testTenantUUID, UserId: "alice", OwnerGrant: g})
			return err
		},
		"task": func() error {
			_, err := f.svc.CreateGatewayTask(ctx, &brokerv1.CreateGatewayTaskRequest{TenantId: testTenantUUID, OwnerUserId: "alice", OwnerGrant: g, Prompt: "p"})
			return err
		},
		"workflow": func() error {
			_, err := f.svc.ListWorkflows(ctx, &brokerv1.ListWorkflowsRequest{TenantId: testTenantUUID, OwnerGrant: g})
			return err
		},
	} {
		if err := call(); status.Code(err) != codes.PermissionDenied {
			t.Errorf("%s: want PermissionDenied, got %v", name, err)
		}
	}
	for _, r := range deniedReasons(f.aud) {
		if r != "grant_kind_refused" {
			t.Errorf("denied for %q, want grant_kind_refused", r)
		}
	}
}

func TestMintSessionGrant_AnswerGrant(t *testing.T) {
	f := newAnswerFixture(t)
	ctx := auth.WithIdentity(context.Background(), &auth.Identity{TenantID: testTenantUUID, Email: "alice", ExpiresAt: time.Now().Add(time.Minute)})
	resp, err := f.north.MintSessionGrant(ctx, &brokerv1.MintSessionGrantRequest{SessionId: f.session, TurnId: f.turn})
	if err != nil {
		t.Fatal(err)
	}
	g, err := gatewaygrant.Verify(testGrantKey, resp.AnswerGrant, false)
	if err != nil || g.Kind != gatewaygrant.KindAnswer || g.Subject != "alice" || g.GrantID != f.session+"/"+f.turn || time.Until(g.Expires) < 11*time.Hour {
		t.Fatalf("answer grant = %+v err=%v", g, err)
	}
	if g, err := gatewaygrant.Verify(testGrantKey, resp.OwnerGrant, false); err != nil || time.Until(g.Expires) > time.Minute {
		t.Fatalf("owner grant = %+v err=%v, want it bounded by the bearer still", g, err)
	}
	if resp, err := f.north.MintSessionGrant(ctx, &brokerv1.MintSessionGrantRequest{}); err != nil || resp.AnswerGrant != "" {
		t.Fatalf("not asked for: grant=%q err=%v", resp.GetAnswerGrant(), err)
	}
	for _, r := range []*brokerv1.MintSessionGrantRequest{
		{SessionId: f.session}, {TurnId: f.turn}, {SessionId: "../../x", TurnId: f.turn}, {SessionId: f.session, TurnId: "a|b"},
	} {
		if _, err := f.north.MintSessionGrant(ctx, r); status.Code(err) != codes.InvalidArgument {
			t.Errorf("%v: want InvalidArgument, got %v", r, err)
		}
	}
}

func TestSaveChatAnswer_RejectsOtherContent(t *testing.T) {
	f := newAnswerFixture(t)
	f.write(t, "alice", `[{"role":"user","text":"q","open":"`+f.turn+`"}]`)
	for _, m := range []string{``, `{}`, `[]`, `["x"]`, `[{"role":"user","text":"injected"}]`, `[{"role":"system"}]`} {
		if _, err := f.save(f.grant(t, "alice"), m); status.Code(err) != codes.InvalidArgument {
			t.Errorf("%q: want InvalidArgument, got %v", m, err)
		}
	}
}

// The page and the gateway finish together: one answer, whoever is first.
func TestSaveChatAnswer_RacingThePage(t *testing.T) {
	f := newAnswerFixture(t)
	g := f.grant(t, "alice")
	for i := 0; i < 50; i++ {
		f.write(t, "alice", `[{"role":"user","text":"q","open":"`+f.turn+`"}]`)
		var wg sync.WaitGroup
		wg.Add(2)
		go func() {
			defer wg.Done()
			rec := `{"messages":[{"role":"user","text":"q"},{"role":"assistant","text":"42"}]}`
			if _, err := f.ws.Write(context.Background(), testTenantUUID, "alice", f.path(), []byte(rec)); err != nil {
				t.Error(err)
			}
		}()
		go func() {
			defer wg.Done()
			if _, err := f.save(g, `[{"role":"assistant","text":"42"}]`); err != nil {
				t.Error(err)
			}
		}()
		wg.Wait()
		if got := f.read(t, "alice")["messages"]; !reflect.DeepEqual(got, messagesOf(t, `[{"role":"user","text":"q"},{"role":"assistant","text":"42"}]`)) {
			t.Fatalf("round %d: %v", i, got)
		}
	}
}
