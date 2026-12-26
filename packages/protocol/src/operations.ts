import { z } from "zod";
import {
  Ask,
  AskDetail,
  AskInput,
  AskKind,
  AskResult,
  AskState,
  DEFAULT_PROJECT,
  InstalledPlugin,
  LaneName,
  Letter,
  Line,
  Me,
  PluginInput,
  ProjectIcon,
  ProjectName,
  ProjectSummary,
  PushDevice,
  PushLogEntry,
  Looker,
  PushSubscriptionInput,
  QueueView,
  Scope,
  Settings,
  SettingsChange,
  Sha256,
  ShowbyEvent,
  Theme,
  ThrowOut,
  Token,
  TokenInput,
  VerdictInput,
} from "./model.ts";
import {
  type PairRequest,
  Pairing,
  PairingInput,
  Passkey,
  type PasskeyAssertion,
  PasskeyCreationOptions,
  PasskeyRegistration,
  type PasskeyRequestOptions,
  Session,
  DeviceLabel,
} from "./devices.ts";
import type { PageView } from "./paths.ts";
import { EmptyPage, EmptyWordsInput, SetBackdropInput } from "./backdrop-schema.ts";
import { GUEST, GuestInput, OpinionInput, ShareLabel, ShareMade, Shared } from "./shares.ts";
import {
  DeleteMapInput,
  EditMapInput,
  RenameMapInput,
  EditMapResult,
  MapPlace,
  MapSummary,
  MapView,
} from "./maps.ts";
import { HallEntry, HallInput, PutInHallInput, WriteHowInput } from "./hall.ts";
import { ReopenedAsk, TakeBackInput } from "./taken-back.ts";
import { SnoozeInput, SnoozeResult, UnsnoozeInput } from "./snooze.ts";

const Id = z.object({ id: z.number().int() });
const None = z.object({}).optional();

/** `null` lets any caller in; GUEST only a friend's page, with the cookie its link gave it. */
export type OperationScope = Scope | readonly Scope[] | null | typeof GUEST;

function op<I extends z.ZodType, O extends z.ZodType>(scope: OperationScope, input: I, output: O) {
  return { scope, input, output };
}

export function permits(scope: OperationScope, held: readonly Scope[]): boolean {
  if (scope === null) return true;
  if (scope === GUEST) return false;
  if (typeof scope === "string") return held.includes(scope);
  return scope.some((each) => held.includes(each));
}

export function scopesOf(scope: OperationScope): readonly Scope[] {
  if (scope === null || scope === GUEST) return [];
  return typeof scope === "string" ? [scope] : scope;
}

const IconResult = z.object({ project: z.string(), icon: ProjectIcon.optional() });

const ANSWER_OR_REVIEW = ["answer", "review"] as const satisfies readonly Scope[];
/** Reading a map: anyone who reads the record, or an agent within its token's projects. */
const MAP_READERS = ["answer", "review", "watch", "ask"] as const satisfies readonly Scope[];
/** Reading the hall of fame: every signed-in caller, whatever projects its token keeps to. */
const HALL_READERS = ["ask", "answer", "review", "watch"] as const satisfies readonly Scope[];
const Endpoint = z.object({ endpoint: z.string().max(2000) });

export const OPERATIONS = {
  me: op(null, None, Me),

  // Asking
  ask: op("ask", AskInput, AskResult),
  withdraw: op("ask", Id, Ask),
  inbox: op(
    "ask",
    z.object({
      project: ProjectName.default(DEFAULT_PROJECT),
      lane: LaneName,
      ask: z.number().int().optional(),
      wait: z.number().min(0).max(55).optional(),
    }),
    z.object({
      letters: z.array(Letter),
      /** What the lane read in the last day, latest first, so an answer lost after it was printed is found. */
      read: z.array(z.object({ askId: z.number().int(), readAt: z.string() })).optional(),
    }),
  ),
  /** An agent puts asks back until a time, as "not now" does; the person's own snooze stays theirs. */
  snoozeAsks: op("ask", SnoozeInput, SnoozeResult),
  /** An agent brings back early the asks an agent put back; the person's `unsnooze` brings back any. */
  unsnoozeAsks: op("ask", UnsnoozeInput, SnoozeResult),
  ack: op(
    "ask",
    z.object({ ids: z.array(z.number().int()) }),
    z.object({ acked: z.number().int() }),
  ),
  /** These answers are being given to a command or shown without being marked read, so one taken
   * back later is told. `standing` are those the person has not taken back. */
  handOver: op(
    "ask",
    z.object({ ids: z.array(z.number().int()) }),
    z.object({ standing: z.array(z.number().int()) }),
  ),
  /** The asks whose answers were taken back that still wait, for a new answer or to be read. */
  reopened: op("ask", None, z.object({ asks: z.array(ReopenedAsk) })),

  // The queue and answering
  queue: op("answer", None, QueueView),
  /** The quick asks waiting, oldest first. */
  quick: op("answer", None, z.object({ asks: z.array(Ask) })),
  answer: op(
    "answer",
    z.object({
      id: z.number().int(),
      verdict: VerdictInput,
      /** Send the friends' views standing on the ask with the answer. "Not now" sends none. */
      withViews: z.boolean().optional(),
    }),
    Ask,
  ),
  /** The person takes an answer back: the ask is open again, first in line. `told` when an agent
   * had read the answer, so its lane gets a letter. Taking back twice changes nothing. */
  takeBack: op("answer", TakeBackInput, z.object({ ask: Ask, told: z.boolean() })),
  seeFyis: op(
    "answer",
    z
      .object({
        through: z.number().int().optional(),
        /** Only this project's fyis, as a filtered list shows them. */
        project: ProjectName.optional(),
        lane: LaneName.optional(),
      })
      .optional(),
    z.object({ seen: z.number().int() }),
  ),
  unsnooze: op("answer", Id, Ask),
  /** The person stars an ask or fyi, in any state, to find it again, or takes the star off. */
  favorite: op("answer", z.object({ id: z.number().int(), on: z.boolean() }), Ask),
  setDuration: op(
    "answer",
    z.object({ id: z.number().int(), index: z.number().int(), duration: z.number().nonnegative() }),
    Ask,
  ),

  // Sharing one ask with a friend (shares.ts). The friend's page holds a guest cookie, never a scope.
  shareAsk: op("answer", z.object({ id: z.number().int(), label: ShareLabel }), ShareMade),
  revokeShare: op("answer", Id, z.object({ revoked: z.boolean() })),
  sharedAsk: op(GUEST, GuestInput, Shared),
  giveOpinion: op(GUEST, OpinionInput, Shared),
  takeBackOpinion: op(GUEST, GuestInput, Shared),

  // Second look
  held: op("review", None, z.object({ asks: z.array(Ask) })),
  release: op("review", z.object({ id: z.number().int(), question: Line.optional() }), Ask),
  return: op("review", z.object({ id: z.number().int(), reason: Line }), Ask),

  // The record
  getAsk: op("watch", Id, AskDetail),
  listAsks: op(
    "watch",
    z
      .object({
        project: ProjectName.optional(),
        /** The lane within its project; give `project` too, or it matches that lane in any project. */
        lane: LaneName.optional(),
        state: AskState.optional(),
        kind: AskKind.optional(),
        thing: z.string().optional(),
        /**
         * Words to find, case ignored: each must appear in the question, note, thing, project,
         * lane, a choice or its description, a file's name or label, the return reason or an answer's words; "1104"
         * or "#1104" also finds that ask.
         */
        search: z.string().max(200).optional(),
        /** Only the person's favorites, the newest made first. Needs `answer`. */
        favorites: z.boolean().optional(),
        before: z.number().int().optional(),
        limit: z.number().int().min(1).max(200).optional(),
      })
      .optional(),
    z.object({ asks: z.array(Ask), next: z.number().int().optional() }),
  ),
  events: op(
    "watch",
    z
      .object({
        after: z.number().int().optional(),
        wait: z.number().min(0).max(55).optional(),
        limit: z.number().int().min(1).max(500).optional(),
      })
      .optional(),
    z.object({ events: z.array(ShowbyEvent), next: z.number().int() }),
  ),

  // Projects. One exists from its first ask; none is ever deleted.
  listProjects: op("watch", None, z.object({ projects: z.array(ProjectSummary) })),
  setProject: op("answer", z.object({ name: z.string(), paused: z.boolean() }), ProjectSummary),
  setFocus: op(
    "answer",
    z.object({ project: z.string().nullable() }),
    z.object({ focus: z.string().nullable() }),
  ),

  setProjectIcon: op(
    ["ask", "answer"],
    z.object({
      project: ProjectName,
      blob: Sha256,
      /** Whose choice this is: "person" by default for a caller holding "answer", which alone may say so. */
      by: z.enum(["person", "agent"]).optional(),
    }),
    IconResult,
  ),
  clearProjectIcon: op("answer", z.object({ project: ProjectName }), IconResult),

  // The empty queue: the person's backdrop and words, and their last answers.
  emptyPage: op(["answer", "watch"], None, EmptyPage),
  setBackdrop: op("answer", SetBackdropInput, EmptyPage),
  clearBackdrop: op(
    "answer",
    z.object({ scheme: z.enum(["dark", "light", "both"]).default("both") }),
    EmptyPage,
  ),
  setEmptyWords: op("answer", EmptyWordsInput, EmptyPage),
  lastAnswers: op(
    "watch",
    z.object({ limit: z.number().int().min(1).max(50).optional() }).optional(),
    z.object({ asks: z.array(Ask) }),
  ),

  // Maps: a shared canvas, never an ask (maps.ts). An agent's edit names its lane.
  listMaps: op(
    MAP_READERS,
    /** With `deleted`, only the deleted maps, which are otherwise left out. */
    z.object({ project: ProjectName.optional(), deleted: z.boolean().optional() }).optional(),
    z.object({ maps: z.array(MapSummary) }),
  ),
  getMap: op(MAP_READERS, MapPlace, MapView),
  editMap: op(["ask", "answer"], EditMapInput, EditMapResult),
  /** A deleted map keeps everything and is out of the way until `undeleteMap` brings it back. */
  deleteMap: op(["ask", "answer"], DeleteMapInput, MapSummary),
  undeleteMap: op(["ask", "answer"], DeleteMapInput, MapSummary),
  /** The map answers to its old name too, until another map takes it. */
  renameMap: op(["ask", "answer"], RenameMapInput, MapSummary),
  /** The person has looked at the map's changes up to `through`, or all of them. */
  seeMap: op(
    "answer",
    MapPlace.extend({ through: z.number().int().optional() }),
    z.object({ seen: z.number().int() }),
  ),

  // The hall of fame (hall.ts): the person puts answered asks in; agents read them before asking,
  // and the lane that made one writes how. `putInHall` on an ask already in changes the why.
  hall: op(HALL_READERS, HallInput, z.object({ entries: z.array(HallEntry) })),
  putInHall: op("answer", PutInHallInput, HallEntry),
  takeOutOfHall: op("answer", Id, z.object({ out: z.boolean() })),
  writeHow: op(["ask", "answer"], WriteHowInput, HallEntry),

  // Settings, themes, plugins, tokens
  getSettings: op("watch", None, Settings),
  putSettings: op("admin", SettingsChange, Settings),
  listThemes: op("watch", None, z.object({ themes: z.array(Theme) })),
  putTheme: op("admin", Theme, Theme),
  deleteTheme: op("admin", z.object({ id: z.string() }), z.object({ deleted: z.boolean() })),
  listPlugins: op("watch", None, z.object({ plugins: z.array(InstalledPlugin) })),
  putPlugin: op("admin", PluginInput, InstalledPlugin),
  setPluginEnabled: op(
    "admin",
    z.object({ id: z.string(), enabled: z.boolean() }),
    InstalledPlugin,
  ),
  deletePlugin: op("admin", z.object({ id: z.string() }), z.object({ deleted: z.boolean() })),
  listTokens: op("admin", None, z.object({ tokens: z.array(Token) })),
  createToken: op("admin", TokenInput, z.object({ token: Token, secret: z.string() })),
  revokeToken: op("admin", Id, ThrowOut.extend({ revoked: z.boolean() })),

  // Push notifications
  /** The VAPID public key, base64url, for pushManager.subscribe. */
  pushKey: op(ANSWER_OR_REVIEW, None, z.object({ publicKey: z.string() })),
  /** Idempotent by endpoint; stores the caller's answer and review scopes. */
  subscribePush: op(ANSWER_OR_REVIEW, PushSubscriptionInput, PushDevice),
  unsubscribePush: op(ANSWER_OR_REVIEW, Endpoint, z.object({ removed: z.boolean() })),
  listPushDevices: op(
    ANSWER_OR_REVIEW,
    None,
    z.object({ devices: z.array(PushDevice), looking: z.array(Looker).optional() }),
  ),
  removePushDevice: op("admin", Id, z.object({ removed: z.boolean() })),
  testPush: op(
    ANSWER_OR_REVIEW,
    z.object({ endpoint: z.string().max(2000).optional() }).optional(),
    z.object({ sent: z.boolean(), devices: z.number().int().optional() }),
  ),

  pushLog: op(
    "admin",
    z.object({ limit: z.number().int().min(1).max(200).optional() }).optional(),
    z.object({ entries: z.array(PushLogEntry) }),
  ),

  // Signed-in devices, pairing and passkeys (devices.ts).
  listSessions: op("admin", None, z.object({ sessions: z.array(Session) })),
  revokeSession: op(null, Id, ThrowOut.extend({ revoked: z.boolean() })),
  renameSession: op(
    null,
    z.object({ id: z.number().int().optional(), label: DeviceLabel }),
    Session,
  ),
  startPairing: op(["answer", "review"], PairingInput, Pairing),
  passkeyRegisterOptions: op(["answer", "review"], None, PasskeyCreationOptions),
  passkeyRegister: op(["answer", "review"], PasskeyRegistration, Passkey),
  listPasskeys: op("admin", None, z.object({ passkeys: z.array(Passkey) })),
  removePasskey: op("admin", Id, ThrowOut.extend({ removed: z.boolean() })),
} as const;

export type OperationName = keyof typeof OPERATIONS;
export type Input<K extends OperationName> = z.input<(typeof OPERATIONS)[K]["input"]>;
export type Output<K extends OperationName> = z.output<(typeof OPERATIONS)[K]["output"]>;

export interface Actor {
  scopes: readonly Scope[];
  project?: string;
  lane?: string;
  tokenId?: number;
  sessionId?: number;
  /** A friend's page: the link it came through. Such a caller holds no scope. */
  shareId?: number;
}

export const BlobRecord = z.object({
  sha256: Sha256,
  size: z.number().int().nonnegative(),
  mime: z.string().optional(),
  /** Seconds, when the server could read it from the file. */
  duration: z.number().nonnegative().optional(),
});
export type BlobRecord = z.infer<typeof BlobRecord>;

export interface PutBlobOptions {
  /** Bytes per part. A larger body of known size goes up in parts. Default 32 MiB. */
  partSize?: number;
  onProgress?: (progress: { sent: number; total: number }) => void;
}

export type ShowbyClient = {
  [K in OperationName]: undefined extends Input<K>
    ? (input?: Input<K>) => Promise<Output<K>>
    : (input: Input<K>) => Promise<Output<K>>;
} & {
  hasBlob(sha256: string): Promise<boolean>;
  putBlob(
    sha256: string,
    body: Blob | ArrayBuffer | Uint8Array | ReadableStream<Uint8Array>,
    options?: PutBlobOptions,
  ): Promise<BlobRecord>;
  fileUrl(askId: number, index: number): string;
  /** A clip's still, when its file has a `poster`. */
  posterUrl(askId: number, index: number): string;
  readFile(askId: number, index: number): Promise<Response>;
  /** Where a page file opens, and everything it is made of. */
  openPage(askId: number, index: number): Promise<PageView>;
  readPageFile(view: PageView, path: string): Promise<Response>;
  /** A map note's picture or clip, or with `poster` a clip's still. */
  mapFileUrl(mapId: number, noteId: number, poster?: boolean): string;
  readMapFile(mapId: number, noteId: number): Promise<Response>;
  /** A file the person attached to an answer, by the answer's verdict id and the file's place. */
  answerFileUrl(verdictId: number, index: number): string;
  readAnswerFile(verdictId: number, index: number): Promise<Response>;
  pluginUrl(pluginId: string, path: string): string;
  signIn(token: string, label?: string): Promise<Me>;
  signOut(): Promise<void>;
  pair(request: PairRequest): Promise<Me>;
  /** A friend's page spends a link's secret on a guest cookie, and gets the ask it shows. */
  openShare(secret: string): Promise<Shared>;
  passkeyOptions(): Promise<PasskeyRequestOptions>;
  passkeySignIn(assertion: PasskeyAssertion): Promise<Me>;
};
