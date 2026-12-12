import { normalizeThreadGroupName } from '../../entry/src/main/ets/bridge/ThreadGroups.ts';
import { AuthSettingsWriteScope, DEFAULT_RUNTIME_MODE, ThreadGroup, AuthAccessWriteScope, AuthOrchestrationOperateScope, AuthOrchestrationReadScope, EnvironmentId, MessageId, ProjectId, ProviderApprovalDecision,
  ProviderInstanceId, RunId, RuntimeRequestId, ThreadId, TurnItemId, WS_METHODS, clientRpcRequiredScopes, sessionGrantsScope,
  type ChatAttachment, AttachmentCreateUploadUrlInput, type OrchestrationV2ThreadProjection } from '@t3tools/contracts';
import { RemoteEnvironmentAuthorization } from '@t3tools/client-runtime/authorization/service';
import { EnvironmentSupervisor } from '@t3tools/client-runtime/connection';
import * as Commands from '@t3tools/client-runtime/operations/commands';
import { ManagedRelay } from '@t3tools/client-runtime/relay';
import { requestGuarded, RpcPermissionGuard, scopeRequiredError } from '@t3tools/client-runtime/rpc/client';
import { fetchEnvironmentSessionState } from '@t3tools/client-runtime/state/session';
import * as SecureRandom from 'effect/crypto/SecureRandom';
import * as Effect from 'effect/Effect';
import * as Option from 'effect/Option';
import * as Schema from 'effect/Schema';
import * as SubscriptionRef from 'effect/SubscriptionRef';
import type { ChatCommand, HandoffTarget, NativeAttachment } from '../../entry/src/main/ets/bridge/ChatMessages.ts';
import { resolveOhosSendDispatchMode } from './sendDispatch.ts';

const fail = (message: string) => Effect.fail(new Error(message));

export const readSession = Effect.gen(function* () {
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const prepared = Option.getOrUndefined(yield* SubscriptionRef.get(supervisor.prepared));
  if (prepared === undefined) return yield* fail('Connect to the environment to continue.');
  const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
  const remoteAuthorization = yield* Effect.serviceOption(RemoteEnvironmentAuthorization);
  return yield* fetchEnvironmentSessionState({ prepared, signer, remoteAuthorization }).pipe(Effect.timeout('6 seconds'));
});

export const projectGrants = (session: Effect.Success<typeof readSession>) => ({
  canRead: sessionGrantsScope(session, AuthOrchestrationReadScope),
  canOperate: sessionGrantsScope(session, AuthOrchestrationOperateScope),
  canWriteSettings: sessionGrantsScope(session, AuthSettingsWriteScope),
  canAdminister: sessionGrantsScope(session, AuthAccessWriteScope),
});

const approvalDecision = Schema.decodeUnknownSync(ProviderApprovalDecision);
const uploadMetadata = Schema.decodeUnknownSync(AttachmentCreateUploadUrlInput);

const uploadAttachment = Effect.fn('HarmonyChat.uploadAttachment')(function* (attachment: NativeAttachment, fetch: typeof globalThis.fetch) {
  const payload = yield* Effect.try(() => uploadMetadata({ type: attachment.type, name: attachment.name,
    mimeType: attachment.mimeType, sizeBytes: attachment.bytes.byteLength }));
  const supervisor = yield* EnvironmentSupervisor.EnvironmentSupervisor;
  const prepared = Option.getOrUndefined(yield* SubscriptionRef.get(supervisor.prepared));
  if (!prepared) return yield* fail('The attachment environment is disconnected.');
  return yield* Effect.uninterruptibleMask((restore) => Effect.gen(function* () {
    const { attachmentId, relativeUrl } = yield* requestGuarded(WS_METHODS.attachmentsCreateUploadUrl, payload).pipe(Effect.timeout('15 seconds'));
    const remove = requestGuarded(WS_METHODS.attachmentsDelete, { attachmentId }).pipe(Effect.timeout('5 seconds'), Effect.ignore);
    const origin = new URL(prepared.httpBaseUrl);
    const url = new URL(relativeUrl, origin);
    if (url.origin !== origin.origin || url.username || url.password || !url.pathname.startsWith('/api/attachments/upload/')) {
      yield* remove;
      return yield* fail('Invalid upload destination');
    }
    const headers: Record<string, string> = { 'content-type': payload.mimeType };
    const authorization = prepared.httpAuthorization;
    if (authorization?._tag === 'Bearer') headers.authorization = `Bearer ${authorization.token}`;
    else if (authorization?._tag === 'Dpop') {
      const signer = yield* Effect.serviceOption(ManagedRelay.ManagedRelayDpopSigner);
      if (Option.isNone(signer)) { yield* remove; return yield* fail('Secure attachment authorization is unavailable.'); }
      headers.authorization = `DPoP ${authorization.accessToken}`;
      headers.dpop = yield* signer.value.createProof({ method: 'POST', url: url.href, accessToken: authorization.accessToken }).pipe(Effect.onError(() => remove));
    }
    const transfer = Effect.tryPromise(async (signal) => {
      const response = await fetch(url.href, { method: 'POST', headers,
        body: attachment.bytes, signal, redirect: 'error' });
      if (!response.ok) throw new Error('The host declined the attachment upload.');
    }).pipe(Effect.timeout('60 seconds'));
    yield* restore(transfer).pipe(Effect.onError(() => remove));
    const ref = { id: attachmentId, name: payload.name, sizeBytes: payload.sizeBytes };
    return payload.type === 'file' ? { ...ref, type: 'file', mimeType: payload.mimeType } satisfies ChatAttachment :
      { ...ref, type: 'image', mimeType: payload.mimeType } satisfies ChatAttachment;
  }));
});

export function executeChat(command: ChatCommand, projection: OrchestrationV2ThreadProjection | undefined, fetch: typeof globalThis.fetch) {
  const action = Effect.gen(function* () {
    const threadId = ThreadId.make(command.threadId ?? 'new-thread');
    const input = { threadId, creationSource: 'mobile' as const };
    const text = command.text?.trim() ?? '';
    const requestId = command.requestId ?? '';
    const instanceId = command.instanceId;
    const slug = command.model;
    const modelSelection = instanceId && slug ? { instanceId: ProviderInstanceId.make(instanceId), model: slug, ...(command.modelOptions !== undefined ? { options: command.modelOptions } : {}) } : undefined;
    switch (command.kind) {
      case 'send': case 'create': {
        const creating = command.kind === 'create';
        if ((creating && (!command.projectId || !modelSelection)) || (!creating && projection === undefined)) {
          return yield* fail('Wait for the thread to load and select a model.');
        }
        if (creating && command.worktreeBase?.trim() && !command.projectCwd) return yield* fail('Select a project workspace.');
        const files = command.attachments ?? [];
        if ((!text && files.length === 0) || text.length > 120_000) return yield* fail('Enter a prompt of up to 120,000 characters.');
        if (files.length > 8 || files.reduce((total, file) => total + file.bytes.byteLength, 0) > 24 * 1024 * 1024) {
          return yield* fail('Attach up to eight files totaling 24 MiB.');
        }
        const random = yield* SecureRandom.SecureRandom;
        const id = creating ? ThreadId.make(yield* random.uuidV4()) : threadId;
        const messageId = MessageId.make(yield* random.uuidV4());
        const attachments: ChatAttachment[] = [];
        yield* Effect.forEach(files, (file) => uploadAttachment(file, fetch).pipe(Effect.tap((asset) => Effect.sync(() => { attachments.push(asset); }))),
          { discard: true }).pipe(Effect.onError(() => Effect.forEach(attachments, (asset) =>
            requestGuarded(WS_METHODS.attachmentsDelete, { attachmentId: asset.id }).pipe(Effect.timeout('5 seconds'), Effect.ignore), { discard: true })));
        const title = (text.split('\n')[0] || attachments[0]?.name || 'New thread').slice(0, 80).trim();
        const runtimeMode = creating ? (command.runtimeMode ?? DEFAULT_RUNTIME_MODE) : projection!.thread.runtimeMode;
        const interactionMode = creating ? 'default' : projection!.thread.interactionMode;
        yield* Commands.startThreadTurn({ ...input, threadId: id, modelSelection,
          message: { messageId, role: 'user', text, attachments }, runtimeMode, interactionMode,
          ...(creating ? { titleSeed: title, bootstrap: { createThread: { projectId: ProjectId.make(command.projectId!), title,
            modelSelection: modelSelection!, runtimeMode, interactionMode, createdAt: new Date().toISOString(), branch: null, worktreePath: null },
            ...(command.worktreeBase?.trim() ? { prepareWorktree: { projectCwd: command.projectCwd ?? '', baseBranch: command.worktreeBase.trim(), startFromOrigin: command.startFromOrigin ?? true, requireWorktree: true } } : {}) } } :
            { dispatchMode: resolveOhosSendDispatchMode(projection) }),
          resendAfterSocketLoss: false,
        });
        return id;
      }
      case 'stop': yield* Commands.interruptThreadTurn(input); return '';
      case 'model':
        if (!modelSelection) return yield* fail('Select a model.');
        yield* Commands.updateThreadMetadata({ ...input, modelSelection }); return '';
      case 'reorder-queued': {
        const before = command.beforeRunId;
        if (!command.threadId?.trim() || !command.runId?.trim() || before === command.runId || (before !== null && !before?.trim())) {
          return yield* fail('Select a queued run and a valid position.');
        }
        yield* Commands.reorderQueuedRun({ ...input, runId: RunId.make(command.runId), beforeRunId: before === null ? null : RunId.make(before) });
        return '';
      }
      case 'cancel-queued':
        if (!command.runId) return yield* fail('Select a queued run.');
        yield* Commands.cancelQueuedRun({ ...input, runId: RunId.make(command.runId) }); return '';
      case 'edit-queued':
        if (!command.runId || !text || text.length > 120_000) return yield* fail('Enter a queued prompt.');
        yield* Commands.editQueuedRun({ ...input, runId: RunId.make(command.runId), text }); return '';
      case 'approval':
        yield* Commands.respondToThreadApproval({ ...input, requestId: RuntimeRequestId.make(requestId), decision: approvalDecision(command.decision) });
        return '';
      case 'input': {
        const answers = Object.fromEntries((command.answers ?? []).filter((answer) => answer.values.length > 0)
          .map((answer) => [answer.id, answer.multiple ? answer.values : answer.values[0]]));
        yield* Commands.respondToThreadUserInput({ ...input, requestId: RuntimeRequestId.make(requestId), answers });
        return '';
      }
      case 'dismiss-input': yield* Commands.dismissThreadUserInput({ ...input, requestId: RuntimeRequestId.make(requestId) }); return '';
      case 'handoff-options': {
        const { options } = yield* requestGuarded(WS_METHODS.threadHandoffOptions, { threadId });
        return JSON.stringify(options.map((option): HandoffTarget => ({ id: option.environmentId, label: option.label,
          reason: option.reason ?? '', projectId: option.projectId ?? '',
          projects: (option.projectChoices ?? []).map((project) => ({ id: project.id, title: project.title })) })));
      }
      case 'handoff': {
        const turnItemId = TurnItemId.make(requestId);
        if (command.decision === 'decline') yield* requestGuarded(WS_METHODS.threadHandoffCancel, { threadId, turnItemId });
        else if (command.destinationId) yield* requestGuarded(WS_METHODS.threadHandoffStart, { threadId, turnItemId,
          environmentId: EnvironmentId.make(command.destinationId), ...(command.projectId ? { projectId: ProjectId.make(command.projectId) } : {}) });
        else return yield* fail('Select a destination.');
        return '';
      }
      case 'link-options': {
        const { links } = yield* requestGuarded(WS_METHODS.peerLinksNames, {});
        return JSON.stringify(links.map((link): HandoffTarget => ({ id: link.environmentId, label: link.label, projects: [], reason: '', projectId: '' })));
      }
      case 'link-answer': {
        const turnItemId = TurnItemId.make(requestId);
        if (command.decision === 'decline') yield* requestGuarded(WS_METHODS.peerLinksAnswerRequest, { threadId, turnItemId, answer: { type: 'decline' } });
        else if (command.destinationId) yield* requestGuarded(WS_METHODS.peerLinksAnswerRequest, { threadId, turnItemId,
          answer: { type: 'use-existing', environmentId: EnvironmentId.make(command.destinationId) } });
        else if (command.address && command.pairingCode) {
          const url = new URL(command.address.trim());
          if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
            return yield* fail('Enter an HTTP or HTTPS server origin.');
          }
          yield* requestGuarded(WS_METHODS.peerLinksAnswerRequest, { threadId, turnItemId,
            answer: { type: 'link', urls: [url.origin], pairingCode: command.pairingCode.trim(), access: 'approval-required' } });
        } else return yield* fail('Choose a linked environment or enter an address and pairing code.');
        return '';
      }
      case 'visit': yield* Commands.visitThread({ ...input, visitedAt: new Date().toISOString(), opened: true }); return '';
      case 'set-group': {
        if (!command.threadId?.trim() || command.expectedGroup === undefined) return yield* fail('Missing group context.');
        const decode = Schema.decodeUnknownSync(Schema.NullOr(ThreadGroup));
        const expectedGroup = yield* Effect.try(() => decode(command.expectedGroup));
        let group;
        if (command.newGroupName !== undefined) {
          const name = normalizeThreadGroupName(command.newGroupName);
          if (!name) return yield* fail('Enter a group name.');
          const random = yield* SecureRandom.SecureRandom;
          group = { id: yield* random.uuidV4(), name };
        } else group = yield* Effect.try(() => decode(command.group));
        yield* Commands.setThreadGroup({ ...input, group, expectedGroup });
        return '';
      }
      case 'rename':
        if (!text || text.length > 160) return yield* fail('Enter a thread title.');
        yield* Commands.updateThreadMetadata({ ...input, title: text }); return '';
      case 'settle': yield* Commands.settleThread(input); return '';
      case 'unsettle': yield* Commands.unsettleThread({ ...input, reason: 'user' }); return '';
      case 'archive': yield* Commands.archiveThread(input); return '';
      case 'restore': yield* Commands.unarchiveThread(input); return '';
      default: return yield* fail('Unknown chat command.');
    }
  });
  return Effect.gen(function* () {
    const session = yield* readSession;
    if (['create', 'send', 'reorder-queued', 'set-group', 'settle', 'unsettle', 'archive', 'restore'].includes(command.kind) &&
      !sessionGrantsScope(session, AuthOrchestrationOperateScope)) {
      return yield* scopeRequiredError(AuthOrchestrationOperateScope);
    }
    return yield* action.pipe(Effect.provideService(RpcPermissionGuard, {
      authorize: (_id, method, data) => {
        const missing = clientRpcRequiredScopes(method, data).find((scope) => !sessionGrantsScope(session, scope));
        return missing === undefined ? Effect.void : Effect.fail(scopeRequiredError(missing));
      },
    }));
  });
}
