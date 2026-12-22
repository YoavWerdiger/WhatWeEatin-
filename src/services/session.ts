import {
  doc,
  updateDoc,
  onSnapshot,
  arrayUnion,
  arrayRemove,
  serverTimestamp,
  FieldValue,
  Unsubscribe,
  deleteDoc,
  deleteField,
  Timestamp,
  runTransaction,
} from 'firebase/firestore';
import { quickWinner } from '../utils/quickVote';
import { db, isFirebaseConfigured } from './firebase';
import {
  Session,
  Vote,
  SessionUser,
  Restaurant,
  GameMode,
  RouletteSpinResult,
} from '../types';
import { SESSION, resolveGameMode } from '../utils/constants';

const SESSIONS = 'sessions';

function getRef(code: string) {
  if (!db) throw new Error('Firebase not configured');
  return doc(db, SESSIONS, code);
}

// ---------------------------------------------------------------------------
// Firestore document shape (flat-friendly for Firestore)
// ---------------------------------------------------------------------------

interface SessionDoc {
  id: string;
  code: string;
  hostId: string;
  userIds: string[];
  users: SessionUser[];
  restaurants: Restaurant[];
  votes: Record<string, Vote[]>;
  status: Session['status'];
  matchStrategy: Session['matchStrategy'];
  snoozedMatchRestaurantIds?: string[];
  matchedRestaurant?: Restaurant;
  timerDuration: number;
  timerStartedAt?: number;
  requireUnanimousKeepBrowsing?: boolean;
  requireLobbyReady?: boolean;
  keepBrowsingApprovedBy?: string[];
  lobbyReadyIds?: string[];
  /** May still contain retired values (e.g. `blind_budget`) from older clients. */
  gameMode?: GameMode | string;
  rouletteResult?: RouletteSpinResult;
  fingerPicks?: Record<string, string>;
  createdAt: unknown;
}

function stripUndefinedDeep(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof FieldValue || value instanceof Timestamp) return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripUndefinedDeep(item));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === undefined) continue;
    out[k] = stripUndefinedDeep(v);
  }
  return out;
}

function stripUndefined<T extends Record<string, unknown>>(obj: T): T {
  return stripUndefinedDeep(obj) as T;
}

/** Keep Firestore docs small and free of undefined nested fields. */
export function sanitizeRestaurantForFirestore(r: Restaurant): Restaurant {
  return stripUndefined({
    id: r.id,
    name: r.name,
    image: r.image,
    rating: r.rating,
    reviewCount: r.reviewCount,
    deliveryTime: r.deliveryTime,
    priceLevel: r.priceLevel,
    cuisine: r.cuisine,
    distance: r.distance,
    address: r.address,
    isOpen: r.isOpen,
    isKosher: r.isKosher,
    source: r.source,
    deliveryFee: r.deliveryFee,
    minimumOrder: r.minimumOrder,
    slug: r.slug,
    externalUrl: r.externalUrl,
    // Roulette map pins (guests need them too)
    lat: typeof r.lat === 'number' ? r.lat : undefined,
    lng: typeof r.lng === 'number' ? r.lng : undefined,
  }) as Restaurant;
}

function sessionToDoc(session: Session, uid: string): SessionDoc {
  return stripUndefined({
    id: session.id,
    code: session.code,
    hostId: uid,
    userIds: session.users.map((u) => u.id),
    users: session.users.map((u) => stripUndefinedDeep(u) as SessionUser),
    restaurants: session.restaurants.map((r) => sanitizeRestaurantForFirestore(r)),
    votes: session.votes,
    status: session.status,
    matchStrategy: session.matchStrategy,
    snoozedMatchRestaurantIds: session.snoozedMatchRestaurantIds?.length
      ? session.snoozedMatchRestaurantIds
      : undefined,
    matchedRestaurant: session.matchedRestaurant
      ? sanitizeRestaurantForFirestore(session.matchedRestaurant)
      : undefined,
    timerDuration: session.timerDuration,
    timerStartedAt: session.timerStartedAt,
    requireUnanimousKeepBrowsing: session.requireUnanimousKeepBrowsing,
    requireLobbyReady: session.requireLobbyReady,
    keepBrowsingApprovedBy: session.keepBrowsingApprovedBy?.length
      ? session.keepBrowsingApprovedBy
      : undefined,
    lobbyReadyIds: session.lobbyReadyIds?.length
      ? session.lobbyReadyIds
      : undefined,
    gameMode: resolveGameMode(session.gameMode),
    rouletteResult: session.rouletteResult,
    fingerPicks: session.fingerPicks,
    createdAt: serverTimestamp(),
  }) as unknown as SessionDoc;
}

function docToSession(data: SessionDoc): Session {
  const rawUsers = data.users || [];
  return {
    id: data.id,
    code: data.code,
    hostId: data.hostId,
    users: rawUsers.map((u) => ({
      ...u,
      /** Missing in older Firestore writes reads as falsey and broke matching. */
      isOnline: u.isOnline !== false,
    })),
    restaurants: data.restaurants || [],
    votes: data.votes || {},
    status: data.status || 'waiting',
    matchStrategy: data.matchStrategy || 'consensus',
    snoozedMatchRestaurantIds: data.snoozedMatchRestaurantIds ?? [],
    matchedRestaurant: data.matchedRestaurant,
    timerDuration: data.timerDuration ?? 120,
    timerStartedAt: data.timerStartedAt,
    requireUnanimousKeepBrowsing:
      data.requireUnanimousKeepBrowsing ?? true,
    requireLobbyReady: data.requireLobbyReady ?? true,
    keepBrowsingApprovedBy: data.keepBrowsingApprovedBy ?? [],
    lobbyReadyIds: data.lobbyReadyIds ?? [],
    gameMode: resolveGameMode(data.gameMode),
    rouletteResult: data.rouletteResult,
    fingerPicks: data.fingerPicks,
    createdAt:
      data.createdAt instanceof Timestamp
        ? data.createdAt.toMillis()
        : (data.createdAt as number) || Date.now(),
  };
}

// ---------------------------------------------------------------------------
// CRUD
// ---------------------------------------------------------------------------

export async function createFirebaseSession(
  session: Session,
  uid: string,
): Promise<void> {
  if (!isFirebaseConfigured()) return;
  const ref = getRef(session.code);
  await runTransaction(db!, async (tx) => {
    if ((await tx.get(ref)).exists()) throw new Error('Session code in use');
    tx.set(ref, sessionToDoc(session, uid));
  });
}

export async function joinFirebaseSession(
  code: string,
  user: SessionUser,
): Promise<Session | null> {
  if (!isFirebaseConfigured()) return null;
  const ref = getRef(code);
  return runTransaction(db!, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) return null;
    const data = snap.data() as SessionDoc;
    if (data.users.some((u) => u.id === user.id)) return docToSession(data);
    if (
      data.status !== 'waiting' ||
      !data.users.some((u) => u.id === data.hostId) ||
      data.users.length >= SESSION.MAX_USERS
    ) return null;
    const users = [...data.users, user];
    tx.update(ref, { users, userIds: arrayUnion(user.id) });
    return docToSession({ ...data, users });
  });
}

export async function submitVote(
  code: string,
  userId: string,
  vote: Vote,
): Promise<void> {
  if (!isFirebaseConfigured()) return;

  await updateDoc(getRef(code), {
    ['votes.' + userId]: arrayUnion(vote),
  });
}

export async function setLobbyReady(code: string, userId: string, ready: boolean): Promise<void> {
  if (!isFirebaseConfigured()) return;
  await updateDoc(getRef(code), {
    lobbyReadyIds: ready ? arrayUnion(userId) : arrayRemove(userId),
  });
}

export async function updateSessionField(
  code: string,
  fields: Partial<
    Pick<
      SessionDoc,
      | 'status'
      | 'restaurants'
      | 'timerStartedAt'
      | 'matchedRestaurant'
      | 'votes'
      | 'users'
      | 'snoozedMatchRestaurantIds'
      | 'requireUnanimousKeepBrowsing'
      | 'requireLobbyReady'
      | 'keepBrowsingApprovedBy'
      | 'lobbyReadyIds'
      | 'gameMode'
      | 'rouletteResult'
      | 'fingerPicks'
    >
  >,
): Promise<void> {
  if (!isFirebaseConfigured()) return;
  try {
    const ref = getRef(code);
    const payload: Record<string, unknown> = { ...fields };
    if (fields.restaurants) {
      payload.restaurants = fields.restaurants.map((r) =>
        sanitizeRestaurantForFirestore(r),
      );
    }
    if (fields.matchedRestaurant) {
      payload.matchedRestaurant = sanitizeRestaurantForFirestore(
        fields.matchedRestaurant,
      );
    }
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await updateDoc(ref, stripUndefined(payload) as any);
  } catch (err) {
    console.warn('[Firebase] updateSessionField failed (offline mode):', String(err));
  }
}

/**
 * Enter "matched" without wiping keep-browsing votes when another client already
 * synced the same restaurant (late duplicate match writes were resetting approvals).
 */
export async function syncSessionMatched(
  code: string,
  matchedRestaurant: Restaurant,
  extra?: { snoozedMatchRestaurantIds?: string[]; timerStartedAt?: number },
): Promise<void> {
  if (!isFirebaseConfigured() || !db) return;
  try {
    const ref = getRef(code);
    await runTransaction(db, async (transaction) => {
      const snap = await transaction.get(ref);
      if (!snap.exists()) return;
      const data = snap.data() as SessionDoc;
      const sameMatch =
        data.status === 'matched' &&
        data.matchedRestaurant?.id === matchedRestaurant.id;

      const payload: Record<string, unknown> = {
        status: 'matched',
        matchedRestaurant: sanitizeRestaurantForFirestore(matchedRestaurant),
      };
      if (extra?.snoozedMatchRestaurantIds !== undefined) {
        payload.snoozedMatchRestaurantIds = extra.snoozedMatchRestaurantIds;
      }
      if (!sameMatch) {
        payload.keepBrowsingApprovedBy = [];
      }
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      transaction.update(ref, payload as any);
    });
  } catch (err) {
    console.warn('[Firebase] syncSessionMatched failed:', String(err));
  }
}

/** After "Keep browsing": back to swiping, clear match, remember restaurant so auto-match won't re-fire. */
export async function dismissMatchContinueBrowsing(
  code: string,
  nextSnoozedList: string[],
  extra?: { timerStartedAt?: number },
): Promise<void> {
  if (!isFirebaseConfigured()) return;
  try {
    const ref = getRef(code);
    await updateDoc(ref, {
      status: 'swiping',
      matchedRestaurant: deleteField(),
      snoozedMatchRestaurantIds: nextSnoozedList,
      keepBrowsingApprovedBy: [],
      rouletteResult: deleteField(),
      // Finger mode: everyone picks again after keep browsing
      fingerPicks: deleteField(),
      ...(extra?.timerStartedAt !== undefined
        ? { timerStartedAt: extra.timerStartedAt }
        : {}),
    });
  } catch (err) {
    console.warn('[Firebase] dismissMatchContinueBrowsing failed:', String(err));
  }
}

export async function approveKeepBrowsingVote(
  code: string,
  userId: string,
): Promise<void> {
  if (!isFirebaseConfigured()) return;
  try {
    const ref = getRef(code);
    await updateDoc(ref, {
      keepBrowsingApprovedBy: arrayUnion(userId),
    });
  } catch (err) {
    console.warn('[Firebase] approveKeepBrowsingVote failed:', String(err));
  }
}

/** Removes the player from the session doc so others get a real-time "someone left" update. */
export async function removeUserFromSessionDoc(
  code: string,
  userId: string,
): Promise<void> {
  if (!isFirebaseConfigured()) return;
  try {
    const ref = getRef(code);
    await runTransaction(db!, async (tx) => {
      const snap = await tx.get(ref);
      if (!snap.exists()) return;
      const data = snap.data() as SessionDoc;
      const users = data.users.filter((u) => u.id !== userId);
      if (!users.length) {
        tx.delete(ref);
        return;
      }
      const outcome = data.gameMode === 'quick' && data.status === 'swiping' && users.some(u => u.id === data.hostId)
        ? quickWinner(data.restaurants, users, data.fingerPicks ?? {}) : null;
      tx.update(ref, {
        ...(outcome ? { status: 'matched', matchedRestaurant: outcome } : {}),
        users,
        userIds: arrayRemove(userId),
        ['votes.' + userId]: deleteField(),
        ['fingerPicks.' + userId]: deleteField(),
        lobbyReadyIds: arrayRemove(userId),
        keepBrowsingApprovedBy: outcome ? [] : arrayRemove(userId),
      });
    });
  } catch (err) {
    console.warn('[Firebase] removeUserFromSessionDoc failed:', String(err));
  }
}

export async function deleteSession(code: string): Promise<void> {
  if (!isFirebaseConfigured()) return;
  try {
    const ref = getRef(code);
    await deleteDoc(ref);
  } catch (err) {
    console.warn('[Firebase] deleteSession failed (offline mode):', String(err));
  }
}

// ---------------------------------------------------------------------------
// Real-time listener
// ---------------------------------------------------------------------------

export function subscribeToSession(
  code: string,
  callback: (session: Session) => void,
): Unsubscribe {
  if (!isFirebaseConfigured()) return () => {};

  const ref = getRef(code);
  return onSnapshot(
    ref,
    (snap) => {
      if (snap.exists()) {
        callback(docToSession(snap.data() as SessionDoc));
      }
    },
    (error) => {
      console.warn('[Firebase] Subscription error:', error);
    },
  );
}

// The final ballot and the outcome commit together, even when two players tap at once.
export async function setFingerPick(code: string, userId: string, restaurantId: string): Promise<void> {
  if (!isFirebaseConfigured()) return;
  const ref = getRef(code);
  await runTransaction(db!, async (tx) => {
    const snap = await tx.get(ref);
    if (!snap.exists()) throw new Error('Room unavailable');
    const data = snap.data() as SessionDoc;
    if (data.status !== 'swiping' || data.rouletteResult) return;
    if (!data.users.some(u => u.id === userId) || !data.restaurants.some(r => r.id === restaurantId))
      throw new Error('Invalid selection');
    const fingerPicks = { ...data.fingerPicks, [userId]: restaurantId };
    const outcome = data.gameMode === 'quick' ? quickWinner(data.restaurants, data.users, fingerPicks) : null;
    tx.update(ref, {
      fingerPicks,
      ...(outcome ? { status: 'matched', matchedRestaurant: outcome, keepBrowsingApprovedBy: [] } : {}),
    });
  });
}
