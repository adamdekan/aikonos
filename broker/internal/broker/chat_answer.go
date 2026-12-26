package broker

// chat_answer.go: filing a finished chat answer in its owner's session record.
//
// The page that asked normally writes the answer itself. A run outlives its
// page, so the gateway files the answer as well, and the two meet in the same
// file. The page marks the user message it sends with `"open": "<turn id>"` and
// removes the mark when it writes the answer; the gateway completes a turn only
// while that mark is there, under the lock every write of this user takes.
// Whoever comes second finds nothing to do.

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"strings"
	"time"

	"github.com/google/uuid"
	"go.opentelemetry.io/otel/trace"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"

	"github.com/adamdekan/aikonos/broker/internal/audit"
	"github.com/adamdekan/aikonos/broker/internal/gatewaygrant"
	"github.com/adamdekan/aikonos/broker/internal/ids"
	"github.com/adamdekan/aikonos/broker/internal/workspacefs"
	auditv1 "github.com/adamdekan/aikonos/gen/go/audit/v1"
	brokerv1 "github.com/adamdekan/aikonos/gen/go/broker/v1"
)

// answerGrantTTL is how long after its start a run may still file its answer.
// Longer than the session token on purpose: a run can outlast that. The grant
// is good for one append to one turn, and dies with a block or a revoke-all.
const answerGrantTTL = 12 * time.Hour

// chatAnswerSavedEvent is audit-log only: no SSE event, no contracts.json entry.
const chatAnswerSavedEvent = "aikonos.chat.answer.persisted"

// answerRoles are the transcript entries an answer is made of. A user message
// is not among them: the gateway cannot put words in the user's mouth.
var answerRoles = map[string]bool{"assistant": true, "skills": true, "memory": true, "subagents": true}

func mintAnswerGrant(key []byte, tenant, user, sessionID, turnID string) (string, error) {
	session, serr := uuid.Parse(sessionID)
	turn, terr := uuid.Parse(turnID)
	if serr != nil || terr != nil {
		return "", status.Error(codes.InvalidArgument, "session_id and turn_id must both be UUIDs")
	}
	g, err := gatewaygrant.Mint(key, gatewaygrant.Grant{
		TenantID: tenant, Subject: user, Kind: gatewaygrant.KindAnswer, GrantID: session.String() + "/" + turn.String(),
	}, answerGrantTTL)
	if err != nil {
		return "", status.Errorf(codes.Internal, "mint answer grant: %v", err)
	}
	return g, nil
}

func (s *SandboxService) SaveChatAnswer(ctx context.Context, req *brokerv1.SaveChatAnswerRequest) (*brokerv1.SaveChatAnswerResponse, error) {
	ctx, span := tracer.Start(ctx, "broker.chat.save_answer")
	defer span.End()

	if err := s.requireGatewayPeer(ctx); err != nil {
		return nil, err
	}
	g, err := s.verifyGrant(ctx, req.TenantId, req.AnswerGrant)
	if err != nil {
		return nil, err
	}
	session, turn, ok := strings.Cut(g.GrantID, "/")
	if g.Kind != gatewaygrant.KindAnswer || !ok {
		s.emitGrantDenied(ctx, req.TenantId, g.Owner(), g.Actor, "grant_kind_refused", map[string]any{"kind": g.Kind})
		return nil, status.Error(codes.PermissionDenied, "an answer grant is required")
	}
	answer, err := answerEntries(req.Messages)
	if err != nil {
		return nil, status.Error(codes.InvalidArgument, err.Error())
	}
	if s.deps.Workspace.Local == nil || !s.deps.Workspace.Local.Enabled() {
		return nil, status.Error(codes.FailedPrecondition, "workspace storage is not configured")
	}

	saved := false
	err = s.deps.Workspace.Local.Update(ctx, g.TenantID, g.Owner(), workspacefs.SessionsDirPrefix+session+".json",
		func(record []byte) ([]byte, error) {
			next, err := completeTurn(record, turn, answer, time.Now().UTC())
			saved = next != nil
			return next, err
		})
	switch {
	case errors.Is(err, fs.ErrNotExist):
		return &brokerv1.SaveChatAnswerResponse{}, nil // the session was deleted
	case err != nil:
		return nil, fileError("save chat answer", err)
	}
	if saved {
		s.auditChatAnswer(ctx, g, session)
	}
	return &brokerv1.SaveChatAnswerResponse{Saved: saved}, nil
}

func (s *SandboxService) auditChatAnswer(ctx context.Context, g gatewaygrant.Grant, session string) {
	if s.deps.Audit == nil {
		return
	}
	if err := s.deps.Audit.Emit(ctx, &auditv1.AuditEvent{
		EventId:     ids.EventID(),
		TraceId:     trace.SpanContextFromContext(ctx).TraceID().String(),
		TenantId:    g.TenantID,
		OccurredAt:  timestampNow(),
		ActorUserId: g.Owner(),
		EventType:   chatAnswerSavedEvent,
		ResourceRef: "chat_session:" + session,
		Decision:    auditv1.PolicyDecision_ALLOW,
	}); err != nil {
		audit.RecordEmitFailure(ctx, s.deps.Logger, err, chatAnswerSavedEvent)
	}
}

// answerEntries checks the gateway's messages: a non-empty JSON array of
// entries an answer may hold.
func answerEntries(raw []byte) ([]json.RawMessage, error) {
	var entries []json.RawMessage
	if err := json.Unmarshal(raw, &entries); err != nil || len(entries) == 0 {
		return nil, errors.New("messages must be a non-empty JSON array")
	}
	for _, e := range entries {
		var m struct {
			Role string `json:"role"`
		}
		if err := json.Unmarshal(e, &m); err != nil || !answerRoles[m.Role] {
			return nil, errors.New("messages may only hold assistant, skills, memory and subagents entries")
		}
	}
	return entries, nil
}

// completeTurn returns the session record with the turn's answer in place of
// whatever partial one follows it, or nil when the turn is not waiting for one.
// Everything else in the record is passed through as it is.
func completeTurn(record []byte, turn string, answer []json.RawMessage, now time.Time) ([]byte, error) {
	var rec map[string]json.RawMessage
	if err := json.Unmarshal(record, &rec); err != nil {
		return nil, errors.New("session record is not a JSON object")
	}
	var messages []json.RawMessage
	if err := json.Unmarshal(rec["messages"], &messages); err != nil {
		return nil, errors.New("session record has no message list")
	}
	mark, _ := json.Marshal(turn)
	for i := len(messages) - 1; i >= 0; i-- {
		var msg map[string]json.RawMessage
		if json.Unmarshal(messages[i], &msg) != nil || !bytes.Equal(msg["role"], []byte(`"user"`)) {
			continue
		}
		// Only the last user message can be waiting; a later one closed it.
		if !bytes.Equal(msg["open"], mark) {
			return nil, nil
		}
		delete(msg, "open")
		closed, err := json.Marshal(msg)
		if err != nil {
			return nil, err
		}
		if rec["messages"], err = json.Marshal(append(append(messages[:i:i], closed), answer...)); err != nil {
			return nil, err
		}
		if rec["updated_at"], err = json.Marshal(now.Format("2006-01-02T15:04:05.000Z07:00")); err != nil {
			return nil, err
		}
		return json.Marshal(rec)
	}
	return nil, nil
}
