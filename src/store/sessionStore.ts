import { create } from 'zustand';
import { t } from '../i18n/t';
import {
  Session,
  SessionUser,
  Restaurant,
  Vote,
  VoteType,
  MatchResult,
  MatchStrategy,
  SessionFilters,
  CreateSessionOptions,
  GameMode,
  RouletteSpinResult,
} from '../types';
import { MOCK_RESTAURANTS, generateSessionCode } from '../utils/mockData';
import {
  findMatch,
  getAIDecision,
  getMutualPositiveRestaurants,
  getPickyRanking,
} from '../utils/matching';
import { fetchAllRestaurants } from '../services/restaurants';
import {
  getCurrentLocation,
  UserLocation,
  ensureIsraeliLocation,
} from '../services/location';
import {
  createFirebaseSession,
  joinFirebaseSession,
  submitVote,
  subscribeToSession,
  updateSessionField,
  dismissMatchContinueBrowsing,
  removeUserFromSessionDoc,
  approveKeepBrowsingVote,
  syncSessionMatched,
  setFingerPick,
  setLobbyReady,
} from '../services/session';
import {
  ensureAnonymousAuth,
  isFirebaseConfigured,
  getFirebaseUid,
} from '../services/firebase';
import { SESSION } from '../utils/constants';

import { applyFilters } from '../utils/restaurantFilters';

type Unsubscribe = () => void;

interface SessionState {
  session: Session | null;
  currentCardIndex: number;
  matchResult: MatchResult | null;
  isTimerRunning: boolean;
  timeRemaining: number;
  isLoadingRestaurants: boolean;
  userLocation: UserLocation | null;
  loadError: string | null;
  firebaseUid: string | null;
  isOnline: boolean;

  initAuth: () => Promise<void>;
  createSession: (
    hostId: string,
    hostName: string,
    options?: CreateSessionOptions,
  ) => string;
  loadRestaurants: (filters?: SessionFilters) => Promise<void>;
  joinRemoteSession: (
    code: string,
    userId: string,
    userName: string,
    active?: () => boolean,
  ) => Promise<boolean>;
  /** `force`: the host starts before everyone tapped Ready (after confirming) */
  startSwiping: (force?: boolean) => void;
  /** Host-only: pick a restaurant and sync so the group sees the same roulette winner. */
  /** `pool`: draw only from these (map roulette: restaurants with a pin). */
  spinRoulette: (pool?: Restaurant[]) => Restaurant | null;
  /** Finger mode: this player's own pick (synced per user). */
  pickFingerRestaurant: (userId: string, restaurantId: string) => void;
  /** Finger mode (host): the finger that was chosen → same result path as the roulette. */
  chooseFingerWinner: (restaurantId: string) => void;
  /** After the reel lands, lock in the spun restaurant as the match. */
  confirmRouletteMatch: () => void;
  castVote: (userId: string, restaurantId: string, vote: VoteType) => void;
  nextCard: (finishedUserId?: string) => void;
  checkForMatch: () => MatchResult | null;
  /** After everyone swiped: pick one restaurant from the mutual-like shortlist. */
  confirmMutualMatch: (restaurant: Restaurant) => void;
  /** Register this user's wish to keep browsing; dismisses when rules are satisfied. */
  approveKeepBrowsing: (userId: string) => void;
  finalizeKeepBrowsingIfComplete: () => void;
  toggleLobbyReady: (userId: string) => void;
  triggerAIDecision: () => MatchResult | null;
  setMatchResult: (result: MatchResult) => void;
  startTimer: () => void;
  tickTimer: () => void;
  updateUserOnlineStatus: (userId: string, isOnline: boolean) => void;
  getPickyRanking: () => { user: SessionUser; rejectRate: number }[];
  leaveSession: (explicitUserId?: string) => void;
  /** Shown once when the Firestore `users` list shrinks (someone else left). */
  participantNotice: string | null;
  clearParticipantNotice: () => void;

  _unsubscribe: Unsubscribe | null;
  _syncToFirebase: (fields: Partial<Session>) => void;
}

/** Wall-clock remaining seconds from session timer fields. */
function computeTimeRemaining(
  timerDuration: number,
  timerStartedAt: number | undefined,
  now = Date.now(),
): number {
  if (timerDuration <= 0 || !timerStartedAt) return 0;
  const elapsed = Math.floor((now - timerStartedAt) / 1000);
  return Math.max(0, timerDuration - elapsed);
}

function timerPatchForSession(
  session: Session,
  opts?: { pause?: boolean },
): Pick<SessionState, 'isTimerRunning' | 'timeRemaining'> {
  if (session.timerDuration <= 0) {
    return { isTimerRunning: false, timeRemaining: 0 };
  }
  if (
    session.status === 'swiping' &&
    session.timerStartedAt &&
    !opts?.pause
  ) {
    const remaining = computeTimeRemaining(
      session.timerDuration,
      session.timerStartedAt,
    );
    // The next tick must also process an already expired round after resume.
    return { isTimerRunning: true, timeRemaining: remaining };
  }
  return {
    isTimerRunning: false,
    timeRemaining: session.timerStartedAt
      ? computeTimeRemaining(session.timerDuration, session.timerStartedAt)
      : session.timerDuration,
  };
}

function matchResultFromSession(next: Session): MatchResult {
  const restaurant = next.matchedRestaurant!;
  const agreedUsers = next.users.filter((u) => {
    if (next.gameMode === 'quick' || next.gameMode === 'finger') return next.fingerPicks?.[u.id] === restaurant.id;
    const userVotes = next.votes[u.id] || [];
    return userVotes.some(
      (v) =>
        v.restaurantId === restaurant.id &&
        (v.vote === 'like' || v.vote === 'superlike'),
    );
  });
  return {
    restaurant,
    agreedUsers,
    score: 1,
    strategy: next.matchStrategy,
  };
}

function buildParticipantLeftMessage(
  leavers: SessionUser[],
  hostId: string,
  remainingCount: number,
): string {
  if (remainingCount === 0) {
    return t('participant.empty');
  }

  const label = (u: SessionUser) =>
    u.id === hostId ? t('participant.hostTag', { name: u.name }) : u.name;

  let msg: string;
  if (leavers.length === 1) {
    msg = t('participant.singleLeft', { name: label(leavers[0]!) });
  } else {
    msg = t('participant.multiLeft', {
      names: leavers.map(label).join(', '),
    });
  }

  if (remainingCount === 1) {
    msg += t('participant.soloSuffix');
  }

  return msg;
}

function mergeGameModeFromLocal(
  prev: Session | null,
  next: Session,
): Session {
  if (
    prev &&
    prev.code === next.code &&
    prev.gameMode !== 'swipe' &&
    next.gameMode === 'swipe'
  ) {
    return { ...next, gameMode: prev.gameMode };
  }
  return next;
}

function applyRemoteSessionUpdate(
  getState: () => SessionState,
  updated: Session,
): Partial<SessionState> {
  const prev = getState().session;
  if (!prev || prev.id !== updated.id) return {};
  let next = mergeGameModeFromLocal(prev, updated);

  // Don't wipe a local deck if Firestore still has [] (failed / pending sync).
  if (
    prev &&
    prev.code === next.code &&
    prev.restaurants.length > 0 &&
    next.restaurants.length === 0
  ) {
    next = { ...next, restaurants: prev.restaurants };
  }

  // Re-apply after restaurant merge — spreading `updated` above used to reset gameMode.
  next = mergeGameModeFromLocal(prev, next);

  if (__DEV__ && prev && prev.gameMode !== next.gameMode) {
    console.log(
      `[session] gameMode ${prev.gameMode} → ${next.gameMode} (remote=${updated.gameMode})`,
    );
  }

  const patch: Partial<SessionState> = { session: next };

  if (
    prev &&
    prev.code === next.code &&
    next.users.length < prev.users.length
  ) {
    const nextIds = new Set(next.users.map((u) => u.id));
    const leavers = prev.users.filter((u) => !nextIds.has(u.id));
    if (leavers.length > 0) {
      patch.participantNotice = buildParticipantLeftMessage(
        leavers,
        prev.hostId,
        next.users.length,
      );
    }
  }

  // Stale remote snapshots with [] must not wipe optimistic / peer keep-browsing votes.
  if (
    prev &&
    prev.code === next.code &&
    prev.status === 'matched' &&
    next.status === 'matched' &&
    prev.matchedRestaurant?.id &&
    prev.matchedRestaurant.id === next.matchedRestaurant?.id
  ) {
    const merged = Array.from(
      new Set([
        ...(prev.keepBrowsingApprovedBy ?? []),
        ...(next.keepBrowsingApprovedBy ?? []),
      ]),
    );
    next = { ...next, keepBrowsingApprovedBy: merged };
    patch.session = next;
  }

  if (
    (next.status === 'matched' || next.status === 'expired') &&
    next.matchedRestaurant
  ) {
    const current = getState().matchResult;
    if (
      !current ||
      current.restaurant.id !== next.matchedRestaurant.id
    ) {
      patch.matchResult = matchResultFromSession(next);
    }
    const prevStatus = prev?.status;
    if (prevStatus === 'swiping' || getState().isTimerRunning) {
      Object.assign(
        patch,
        timerPatchForSession(next, { pause: true }),
      );
      // Freeze remaining at the moment we leave swiping (wall clock would keep draining).
      if (prev?.timerStartedAt && prev.timerDuration > 0) {
        patch.timeRemaining = computeTimeRemaining(
          prev.timerDuration,
          prev.timerStartedAt,
        );
      }
      patch.isTimerRunning = false;
    } else {
      patch.isTimerRunning = false;
    }
  } else if (next.status === 'waiting') {
    patch.matchResult = null;
    Object.assign(patch, timerPatchForSession(next, { pause: true }));
  } else if (
    next.status === 'swiping' &&
    !next.matchedRestaurant &&
    getState().matchResult &&
    (next.snoozedMatchRestaurantIds ?? []).includes(
      getState().matchResult!.restaurant.id,
    )
  ) {
    /** Remote "Keep browsing" — same restaurant was snoozed so auto-match won't repeat. */
    patch.matchResult = null;
    Object.assign(patch, timerPatchForSession(next));
  } else if (next.status === 'swiping' && next.timerDuration > 0) {
    Object.assign(patch, timerPatchForSession(next));
  }

  next = mergeGameModeFromLocal(prev, next);
  patch.session = next;

  return patch;
}

function dismissKeepBrowsingCore(
  get: () => SessionState,
  set: (partial: Partial<SessionState>) => void,
) {
  const session = get().session;
  const matchResult = get().matchResult;
  if (!session || !matchResult) return;
  const rid = matchResult.restaurant.id;
  const prev = session.snoozedMatchRestaurantIds ?? [];
  const nextSnoozed = prev.includes(rid) ? prev : [...prev, rid];

  const frozenRemaining = get().timeRemaining;
  const resumeTimer =
    session.timerDuration > 0 && frozenRemaining > 0;
  const now = Date.now();
  const timerStartedAt = resumeTimer
    ? now - (session.timerDuration - frozenRemaining) * 1000
    : session.timerStartedAt;

  set({
    matchResult: null,
    isTimerRunning: resumeTimer,
    timeRemaining: resumeTimer ? frozenRemaining : 0,
    session: {
      ...session,
      status: 'swiping',
      matchedRestaurant: undefined,
      snoozedMatchRestaurantIds: nextSnoozed,
      keepBrowsingApprovedBy: [],
      rouletteResult: undefined,
      fingerPicks: undefined,
      ...(resumeTimer ? { timerStartedAt } : {}),
    },
  });
  void dismissMatchContinueBrowsing(session.code, nextSnoozed, {
    timerStartedAt: resumeTimer ? timerStartedAt : undefined,
  });
}

export const useSessionStore = create<SessionState>((set, get) => ({
  session: null,
  currentCardIndex: 0,
  matchResult: null,
  participantNotice: null,
  isTimerRunning: false,
  timeRemaining: SESSION.DEFAULT_TIMER,
  isLoadingRestaurants: false,
  userLocation: null,
  loadError: null,
  firebaseUid: null,
  isOnline: false,
  _unsubscribe: null,

  // ------------------------------------------------------------------
  // Auth
  // ------------------------------------------------------------------

  initAuth: async () => {
    if (!isFirebaseConfigured()) {
      set({ isOnline: false });
      return;
    }
    const user = await ensureAnonymousAuth();
    set({ firebaseUid: user?.uid ?? null, isOnline: !!user });
  },

  // ------------------------------------------------------------------
  // Internal: push partial updates to Firestore
  // ------------------------------------------------------------------

  _syncToFirebase: (fields) => {
    const { session } = get();
    if (!session || !isFirebaseConfigured()) return;
    updateSessionField(session.code, fields).catch((err) =>
      console.warn('[syncToFirebase]', err),
    );
  },

  // ------------------------------------------------------------------
  // Session lifecycle
  // ------------------------------------------------------------------

  createSession: (hostId, hostName, options) => {
    // Clean up previous subscription
    get()._unsubscribe?.();

    const code = generateSessionCode();
    const uid = getFirebaseUid() || hostId;

    const timerDuration =
      options?.timerDuration !== undefined
        ? options.timerDuration
        : SESSION.DEFAULT_TIMER;
    const requireUnanimousKeepBrowsing =
      options?.requireUnanimousKeepBrowsing !== undefined
        ? options.requireUnanimousKeepBrowsing
        : true;
    const requireLobbyReady =
      options?.requireLobbyReady !== undefined
        ? options.requireLobbyReady
        : true;
    const gameMode: GameMode = options?.gameMode ?? 'swipe';

    const host: SessionUser = {
      id: uid,
      name: hostName,
      isOnline: true,
      hasFinishedSwiping: false,
      votesCount: 0,
      rejectCount: 0,
    };

    const session: Session = {
      id: Math.random().toString(36).slice(2, 10),
      code,
      hostId: uid,
      users: [host],
      restaurants: [],
      votes: {},
      status: 'waiting',
      matchStrategy: 'consensus',
      timerDuration,
      requireUnanimousKeepBrowsing,
      requireLobbyReady,
      gameMode,
      keepBrowsingApprovedBy: [],
      lobbyReadyIds: [],
      createdAt: Date.now(),
    };

    set({
      session,
      currentCardIndex: 0,
      matchResult: null,
      isTimerRunning: false,
      isLoadingRestaurants: false,
      userLocation: null,
      timeRemaining: timerDuration > 0 ? timerDuration : 0,
      loadError: null,
      _unsubscribe: null,
    });

    return code;
  },

  loadRestaurants: async (filters) => {
    const initial = get().session;
    if (!initial || get().isLoadingRestaurants || initial.restaurants.length) return;
    const active = () => get().session?.id === initial.id;
    set({ isLoadingRestaurants: true, loadError: null });
    try {
      const online = isFirebaseConfigured();
      const loc = online ? ensureIsraeliLocation(await getCurrentLocation()) : null;
      if (!active()) return;
      const candidates = loc
        ? await fetchAllRestaurants(loc.latitude, loc.longitude, loc.city)
        : [...MOCK_RESTAURANTS];
      if (!active()) return;
      const restaurants = (filters ? applyFilters(candidates, filters) : candidates)
        .slice(0, SESSION.MAX_RESTAURANTS);
      if (!restaurants.length) return;

      // Publish a complete deck once. Never advertise an empty or unsynced room.
      const session = { ...initial, restaurants };
      if (online) {
        await createFirebaseSession(session, session.hostId);
        if (!active()) {
          void removeUserFromSessionDoc(session.code, session.hostId);
          return;
        }
      }
      set({ session, userLocation: loc });
      if (online) {
        const unsub = subscribeToSession(session.code, (updated) => {
          if (active()) set(applyRemoteSessionUpdate(get, updated));
        });
        set({ _unsubscribe: unsub });
      }
    } catch {
      if (active()) set({ loadError: t('auth.errorNetwork') });
    } finally {
      if (active()) set({ isLoadingRestaurants: false });
    }
  },

  joinRemoteSession: async (code, userId, userName, active) => {
    if (!isFirebaseConfigured()) return false;

    const uid = getFirebaseUid() || userId;
    const user: SessionUser = {
      id: uid,
      name: userName,
      isOnline: true,
      hasFinishedSwiping: false,
      votesCount: 0,
      rejectCount: 0,
    };

    const remoteSession = await joinFirebaseSession(code, user);
    if (!remoteSession) return false;
    if (active && !active()) {
      if (get().session?.id !== remoteSession.id) void removeUserFromSessionDoc(code, uid);
      return false;
    }

    get()._unsubscribe?.();
    const unsub = subscribeToSession(code, (updated) => {
      set(applyRemoteSessionUpdate(get, updated));
    });

    set({
      session: remoteSession,
      userLocation: null,
      isLoadingRestaurants: false,
      currentCardIndex: 0,
      matchResult: null,
      _unsubscribe: unsub,
      ...timerPatchForSession(remoteSession),
    });

    return true;
  },

  startSwiping: (force) => {
    const { session } = get();
    if (!session) return;

    const uid = getFirebaseUid();
    if (uid && session.hostId !== uid) {
      console.warn('[startSwiping] Only the host can start the game');
      return;
    }

    if (session.requireLobbyReady && !force) {
      const ready = new Set(session.lobbyReadyIds ?? []);
      const allReady = session.users.every((u) => ready.has(u.id));
      if (!allReady) {
        console.warn('[startSwiping] Waiting for all players to tap Ready');
        return;
      }
    }

    const now = Date.now();
    const useTimer = session.timerDuration > 0;
    set({
      session: {
        ...session,
        status: 'swiping',
        timerStartedAt: now,
        lobbyReadyIds: [],
      },
      isTimerRunning: useTimer,
      currentCardIndex: 0,
      timeRemaining: useTimer ? session.timerDuration : 0,
    });

    get()._syncToFirebase({
      status: 'swiping',
      timerStartedAt: now,
      lobbyReadyIds: [],
      gameMode: session.gameMode,
    });

    // Start listening for remote updates if online
    if (isFirebaseConfigured() && !get()._unsubscribe) {
      const unsub = subscribeToSession(session.code, (updated) => {
        set(applyRemoteSessionUpdate(get, updated));
      });
      set({ _unsubscribe: unsub });
    }
  },

  spinRoulette: (pool) => {
    const { session } = get();
    if (!session || session.status !== 'swiping' || session.rouletteResult || !session.restaurants.length) return null;
    const available = pool?.length ? pool : session.restaurants;
    const snoozed = session.snoozedMatchRestaurantIds ?? [];
    const fresh = available.filter(r => !snoozed.includes(r.id));
    const candidates = fresh.length ? fresh : available;

    const uid = getFirebaseUid();
    if (uid && session.hostId !== uid) {
      console.warn('[spinRoulette] Only the host can spin');
      return null;
    }

    const pick = candidates[Math.floor(Math.random() * candidates.length)]!;
    const rouletteResult: RouletteSpinResult = {
      restaurantId: pick.id,
      spunAt: Date.now(),
    };

    set({
      session: { ...session, rouletteResult },
    });
    get()._syncToFirebase({ rouletteResult });
    return pick;
  },

  pickFingerRestaurant: (userId, restaurantId) => {
    const { session } = get();
    if (!session || session.status !== 'swiping' || session.rouletteResult) return;
    const picks = { ...session.fingerPicks, [userId]: restaurantId };
    set({ session: { ...session, fingerPicks: picks } });
    void setFingerPick(session.code, userId, restaurantId).catch(() => {
      const current = get().session;
      if (current?.id !== session.id || current.status !== 'swiping') return;
      if (current.fingerPicks === picks) set({ session: { ...current, fingerPicks: session.fingerPicks } });
      set({ participantNotice: t('auth.errorNetwork') });
    });
  },

  chooseFingerWinner: (restaurantId) => {
    const { session } = get();
    if (!session || session.gameMode !== 'finger' || session.status !== 'swiping' || session.rouletteResult) return;
    const uid = getFirebaseUid();
    if (uid && session.hostId !== uid) return;
    if (!session.users.some(u => session.fingerPicks?.[u.id] === restaurantId)) return;
    const rouletteResult: RouletteSpinResult = { restaurantId, spunAt: Date.now() };
    set({ session: { ...session, rouletteResult } });
    get()._syncToFirebase({ rouletteResult });
  },

  confirmRouletteMatch: () => {
    const { session } = get();
    if (!session?.rouletteResult) return;
    if (session.status === 'matched' || session.status === 'expired') return;

    const restaurant = session.restaurants.find(
      (r) => r.id === session.rouletteResult!.restaurantId,
    );
    if (!restaurant) return;

    const result: MatchResult = {
      restaurant,
      agreedUsers: session.gameMode === 'finger'
        ? session.users.filter(u => session.fingerPicks?.[u.id] === restaurant.id) : [],
      score: 1,
      strategy: session.matchStrategy,
    };

    set({
      matchResult: result,
      session: {
        ...session,
        status: 'matched',
        matchedRestaurant: restaurant,
        keepBrowsingApprovedBy: [],
      },
      isTimerRunning: false,
      timeRemaining:
        session.timerDuration > 0 && session.timerStartedAt
          ? computeTimeRemaining(
              session.timerDuration,
              session.timerStartedAt,
            )
          : get().timeRemaining,
    });
    void syncSessionMatched(session.code, restaurant);
  },

  castVote: (userId, restaurantId, vote) => {
    const { session } = get();
    if (!session || session.status !== 'swiping') return;
    if (session.votes[userId]?.some((v) => v.restaurantId === restaurantId)) return;

    const newVote: Vote = { userId, restaurantId, vote, timestamp: Date.now() };
    const userVotes = [...(session.votes[userId] || []), newVote];
    const updatedVotes = { ...session.votes, [userId]: userVotes };

    const updatedUsers = session.users.map((u) =>
      u.id === userId
        ? {
            ...u,
            votesCount: u.votesCount + 1,
            rejectCount:
              vote === 'dislike' ? u.rejectCount + 1 : u.rejectCount,
          }
        : u,
    );

    const snoozed = session.snoozedMatchRestaurantIds ?? [];
    const nextSnoozed = snoozed.filter((id) => id !== restaurantId);
    const snoozeChanged = nextSnoozed.length !== snoozed.length;

    set({
      session: {
        ...session,
        votes: updatedVotes,
        users: updatedUsers,
        ...(snoozeChanged
          ? {
              snoozedMatchRestaurantIds:
                nextSnoozed.length > 0 ? nextSnoozed : undefined,
            }
          : {}),
      },
    });

    // Push vote to Firestore
    if (isFirebaseConfigured() && session.code) {
      submitVote(session.code, userId, newVote).catch((err) =>
        console.warn('[castVote] Firebase push failed:', err),
      );
      if (snoozeChanged) {
        updateSessionField(session.code, {
          snoozedMatchRestaurantIds: nextSnoozed,
        }).catch((err) =>
          console.warn('[castVote] snooze sync failed:', err),
        );
      }
    }
  },

  nextCard: (finishedUserIdParam) => {
    const { currentCardIndex, session } = get();
    if (!session) return;

    const finishedUserId =
      finishedUserIdParam ??
      getFirebaseUid() ??
      session.hostId;
    const nextIndex = currentCardIndex + 1;
    if (nextIndex >= session.restaurants.length) {
      const updatedUsers = session.users.map((u) =>
        u.id === finishedUserId ? { ...u, hasFinishedSwiping: true } : u,
      );
      set({
        currentCardIndex: nextIndex,
        session: { ...session, users: updatedUsers },
      });
    } else {
      set({ currentCardIndex: nextIndex });
    }
  },

  checkForMatch: () => {
    const { session } = get();
    if (!session || session.status !== 'swiping') return null;

    const exclude = session.snoozedMatchRestaurantIds ?? [];
    const result = findMatch(
      session.restaurants,
      session.votes,
      session.users,
      session.matchStrategy,
      exclude,
    );

    if (result) {
      set({
        matchResult: result,
        session: {
          ...session,
          status: 'matched',
          matchedRestaurant: result.restaurant,
          keepBrowsingApprovedBy: [],
        },
        isTimerRunning: false,
        timeRemaining:
          session.timerDuration > 0 && session.timerStartedAt
            ? computeTimeRemaining(
                session.timerDuration,
                session.timerStartedAt,
              )
            : get().timeRemaining,
      });
      void syncSessionMatched(session.code, result.restaurant);
    }

    return result;
  },

  finalizeKeepBrowsingIfComplete: () => {
    const { session, matchResult } = get();
    if (!session || !matchResult) return;
    if (session.status !== 'matched' && session.status !== 'expired') return;
    if (!session.requireUnanimousKeepBrowsing) return;
    const approved = new Set(session.keepBrowsingApprovedBy ?? []);
    if (!session.users.every((u) => approved.has(u.id))) return;
    dismissKeepBrowsingCore(get, set);
  },

  approveKeepBrowsing: (userId) => {
    const { session, matchResult } = get();
    if (!session || !matchResult) return;
    if (session.status !== 'matched' && session.status !== 'expired') return;

    // Prefer the id that exists on the session roster (Firebase uid vs local fallback).
    const rosterId =
      session.users.find((u) => u.id === userId)?.id ??
      session.users.find(
        (u) =>
          u.id === getFirebaseUid() ||
          u.id === get().firebaseUid,
      )?.id ??
      userId;

    if (!session.requireUnanimousKeepBrowsing) {
      dismissKeepBrowsingCore(get, set);
      return;
    }

    if ((session.keepBrowsingApprovedBy ?? []).includes(rosterId)) {
      get().finalizeKeepBrowsingIfComplete();
      return;
    }

    const next = [...(session.keepBrowsingApprovedBy ?? []), rosterId];
    set({
      session: { ...session, keepBrowsingApprovedBy: next },
    });

    if (isFirebaseConfigured()) {
      void approveKeepBrowsingVote(session.code, rosterId);
    }

    get().finalizeKeepBrowsingIfComplete();
  },

  toggleLobbyReady: (userId) => {
    const { session } = get();
    if (!session) return;
    const ids = [...(session.lobbyReadyIds ?? [])];
    const idx = ids.indexOf(userId);
    if (idx >= 0) ids.splice(idx, 1);
    else ids.push(userId);
    set({ session: { ...session, lobbyReadyIds: ids } });
    void setLobbyReady(session.code, userId, idx < 0).catch(() => {
      const current = get().session;
      if (current?.id !== session.id || current.lobbyReadyIds !== ids) return;
      set({ session: { ...current, lobbyReadyIds: session.lobbyReadyIds }, participantNotice: t('auth.errorNetwork') });
    });
  },

  confirmMutualMatch: (restaurant) => {
    const { session } = get();
    if (!session || session.status === 'matched') return;

    const mutual = getMutualPositiveRestaurants(
      session.restaurants,
      session.votes,
      session.users,
    );
    if (!mutual.some((r) => r.id === restaurant.id)) return;

    const nextSnoozed = (session.snoozedMatchRestaurantIds ?? []).filter(
      (id) => id !== restaurant.id,
    );

    const agreedUsers = session.users.filter((u) => {
      const userVotes = session.votes[u.id] || [];
      return userVotes.some(
        (v) =>
          v.restaurantId === restaurant.id &&
          (v.vote === 'like' || v.vote === 'superlike'),
      );
    });

    const result: MatchResult = {
      restaurant,
      agreedUsers,
      score: agreedUsers.length,
      strategy: session.matchStrategy,
    };

    set({
      matchResult: result,
      session: {
        ...session,
        status: 'matched',
        matchedRestaurant: restaurant,
        snoozedMatchRestaurantIds:
          nextSnoozed.length > 0 ? nextSnoozed : undefined,
        keepBrowsingApprovedBy: [],
      },
      isTimerRunning: false,
        timeRemaining:
          session.timerDuration > 0 && session.timerStartedAt
            ? computeTimeRemaining(
                session.timerDuration,
                session.timerStartedAt,
              )
            : get().timeRemaining,
    });
    void syncSessionMatched(session.code, restaurant, {
      snoozedMatchRestaurantIds: nextSnoozed,
    });
  },

  triggerAIDecision: () => {
    const { session } = get();
    if (!session) throw new Error('No active session');

    const result = getAIDecision(
      session.restaurants,
      session.votes,
      session.users,
    );
    if (!result) {
      console.warn('[triggerAIDecision] No restaurants available to pick from');
      return null;
    }

    set({
      matchResult: result,
      session: {
        ...session,
        status: 'matched',
        matchedRestaurant: result.restaurant,
        keepBrowsingApprovedBy: [],
      },
      isTimerRunning: false,
        timeRemaining:
          session.timerDuration > 0 && session.timerStartedAt
            ? computeTimeRemaining(
                session.timerDuration,
                session.timerStartedAt,
              )
            : get().timeRemaining,
    });
    void syncSessionMatched(session.code, result.restaurant);

    return result;
  },

  setMatchResult: (result) => set({ matchResult: result }),

  startTimer: () => {
    const { session } = get();
    if (!session) return;
    const now = Date.now();
    set({
      isTimerRunning: true,
      timeRemaining: session.timerDuration,
      session: { ...session, timerStartedAt: now },
    });
  },

  tickTimer: () => {
    const { isTimerRunning, session, matchResult } = get();
    if (!isTimerRunning || !session || matchResult) return;
    if (session.timerDuration <= 0 || !session.timerStartedAt) return;

    const remaining = computeTimeRemaining(
      session.timerDuration,
      session.timerStartedAt,
    );

    if (remaining <= 0) {
      if (session.status !== 'swiping') {
        set({ timeRemaining: 0, isTimerRunning: false });
        return;
      }

      const result = getAIDecision(
        session.restaurants,
        session.votes,
        session.users,
      );
      if (!result) {
        set({ timeRemaining: 0, isTimerRunning: false });
        return;
      }

      set({
        timeRemaining: 0,
        isTimerRunning: false,
        matchResult: result,
        session: {
          ...session,
          status: 'expired',
          matchedRestaurant: result.restaurant,
        },
      });

      const uid = getFirebaseUid();
      if (!uid || uid === session.hostId) {
        get()._syncToFirebase({
          status: 'expired',
          matchedRestaurant: result.restaurant,
        });
      }
    } else if (remaining !== get().timeRemaining) {
      set({ timeRemaining: remaining });
    }
  },

  updateUserOnlineStatus: (userId, isOnline) => {
    const { session } = get();
    if (!session) return;

    const updatedUsers = session.users.map((u) =>
      u.id === userId ? { ...u, isOnline } : u,
    );
    set({ session: { ...session, users: updatedUsers } });
    get()._syncToFirebase({ users: updatedUsers } as Partial<Session>);
  },

  getPickyRanking: () => {
    const { session } = get();
    if (!session) return [];
    return getPickyRanking(session.users, session.votes);
  },

  clearParticipantNotice: () => set({ participantNotice: null }),

  leaveSession: (explicitUserId) => {
    const { session } = get();
    const uid =
      getFirebaseUid() ?? get().firebaseUid ?? explicitUserId ?? undefined;
    if (session?.code && uid && get()._unsubscribe && isFirebaseConfigured()) {
      void removeUserFromSessionDoc(session.code, uid);
    }

    get()._unsubscribe?.();
    set({
      session: null,
      isLoadingRestaurants: false,
      currentCardIndex: 0,
      matchResult: null,
      participantNotice: null,
      isTimerRunning: false,
      timeRemaining: SESSION.DEFAULT_TIMER,
      _unsubscribe: null,
    });
  },
}));
