import { RuntimeState } from '../../bridge/RuntimeBridge';
import { LocalizationManager } from '../../wiring/LocalizationManager';

export interface HomeEmptyStateAction {
  kind: 'none' | 'pair' | 'environments' | 'newThread';
  label: string;
}

export interface HomeEmptyState {
  kind: 'loading' | 'failed' | 'noEnvironments' | 'unavailable' | 'connecting' | 'noProjects' | 'noThreads';
  title: string;
  detail: string;
  loading: boolean;
  action: HomeEmptyStateAction;
}

export function deriveHomeEmptyState(state: RuntimeState, i18n: LocalizationManager): HomeEmptyState {
  const pendingAction: HomeEmptyStateAction = state.pairingRequested ?
    { kind: 'pair', label: i18n.text('Review pairing link') } : { kind: 'none', label: '' };
  if (state.status === 'failed') {
    return { kind: 'failed', title: i18n.text('Could not start the connection runtime.'), detail: '',
      loading: false, action: pendingAction };
  }
  if (state.status !== 'ready') {
    return { kind: 'loading', title: i18n.text('Loading environments'),
      detail: i18n.text('Checking saved environments on this device.'), loading: true, action: pendingAction };
  }
  if (state.environments.length === 0) {
    return { kind: 'noEnvironments', title: i18n.text('No environments connected'),
      detail: i18n.text('Add an environment to load projects and start coding sessions.'), loading: false,
      action: state.pairingRequested ? pendingAction : { kind: 'pair', label: i18n.text('Add environment') } };
  }
  const offline = state.network === 'offline';
  const hasConnected = !offline && state.environments.some((row): boolean => row.phase === 'connected');
  const hasConnecting = state.environments.some((row): boolean =>
    row.phase === 'connecting' || row.phase === 'reconnecting');
  const hasData = state.home.threads.length > 0;
  if (!hasConnected && (offline || !hasConnecting) && !hasData) {
    return { kind: 'unavailable', title: i18n.text('Environment unavailable'),
      detail: offline ? i18n.text('Offline. Cached threads are still available.') :
        i18n.text('The saved environment is offline. Check the URL or start the environment, then retry.'),
      loading: false, action: state.pairingRequested ? pendingAction : { kind: 'environments', label: i18n.text('Environments') } };
  }
  if (!offline && (hasConnecting || state.home.syncing)) {
    return { kind: 'connecting', title: hasConnected ? i18n.text('Loading threads') : i18n.text('Connecting to environment'),
      detail: i18n.text('Loading projects and threads from the saved environment.'), loading: true, action: pendingAction };
  }
  const canChoose = hasConnected && state.environments.some((row): boolean => row.phase === 'connected' &&
    state.home.canOperate?.[row.id] === true);
  const create: HomeEmptyStateAction = { kind: 'newThread', label: i18n.text('New thread') };
  if (hasConnected && state.home.projects.length === 0) {
    return { kind: 'noProjects', title: i18n.text('No projects found'),
      detail: i18n.text('The connected environment did not report any projects.'), loading: false,
      action: !state.pairingRequested && canChoose ? create : pendingAction };
  }
  const canStart = !offline && state.home.projects.some((project): boolean =>
    state.home.canOperate?.[project.environmentId] === true &&
    state.environments.some((row): boolean => row.id === project.environmentId && row.phase === 'connected'));
  return { kind: 'noThreads', title: i18n.text('No threads yet'),
    detail: i18n.text('Create a task to start a new coding runtime in one of your connected projects.'), loading: false,
    action: state.pairingRequested ? pendingAction : canStart || canChoose ? create : pendingAction };
}

export function shouldShowHomeFab(state: RuntimeState, availableProjectCount: number): boolean {
  if (state.status !== 'ready' || state.network === 'offline') return false;
  const writable = state.environments.some((row): boolean =>
    row.phase === 'connected' && state.home.canOperate?.[row.id] === true);
  if (state.home.threads.length > 0) return availableProjectCount > 0 || writable;
  return writable;
}
