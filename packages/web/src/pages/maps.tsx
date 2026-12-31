// The Maps page: a project's canvas of notes, pictures and clips, edited by the person and by
// agents. What agents changed since the person looked stays marked until they have seen it.
import {
  FRAME_COLORS,
  mediaWidth,
  ShowbyError,
  type Ask,
  type FrameColor,
  type MapChange,
  type MapEdit,
  type MapFrame,
  type MapNote,
  type MapSummary,
  type MapView,
} from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { ChevronDown, Pencil, PanelRightClose, PanelRightOpen, Plus, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, useLocation } from "wouter";
import { PageShape } from "@/components/waiting";
import { KeysFoot } from "@/components/desk";
import { FullView } from "@/components/full-view";
import { Key, KeyPair } from "@/components/key";
import { Column } from "@/components/map-column";
import {
  EditorBox,
  MakeMap,
  MapSearch,
  NewMap,
  PhoneTools,
  Picker,
  type Editor,
} from "@/components/map-editor";
import { ChangeWords, EdgeMarks } from "@/components/map-marks";
import { PhoneMap } from "@/components/map-phone";
import { ChangeChip, DOT, MapWorld } from "@/components/map-world";
import { useKeys, useStage, type StageState } from "@/components/stage";
import { client } from "@/lib/client";
import {
  describe,
  firstMap,
  keys,
  mapQuery,
  queryClient,
  useMapList,
  useProjects,
} from "@/lib/data";
import { keep as remember, kept } from "@/lib/data";
import { relative } from "@/lib/format";
import { MAP_KEYS, mapActionFor, mapSheet, type MapAction } from "@/lib/keys";
import { mediaAsk, mediaAskPlaceholder, upload } from "@/lib/map-media";
import {
  bringInto,
  fileInput,
  findOnMap,
  fit,
  hue,
  frameAt,
  freeSpot,
  byWord,
  itemName,
  changeMeta,
  stepWidth,
  readingOrder,
  stepScale,
  PAD,
  TOP,
  zoomAt,
  type Box,
} from "@/lib/map-view";
import { useDeck, useSize } from "@/lib/use-layout";
import { useMapEdits } from "@/lib/use-map-edits";
import { itemAt, useMapGestures, type Mover } from "@/lib/use-map-gestures";
import { useMapLayout } from "@/lib/use-map-layout";
import { useMapPlace } from "@/lib/use-map-place";

/** The lane at each side of the phone's map where the marks for changes out of view sit. */
const EDGE = 28;
/** Kept per device: "open" while the person keeps the desk's changes column open. */
const COLUMN = "showby.mapColumn";
const mapHref = (project: string, name: string) =>
  `/maps/${encodeURIComponent(project)}/${encodeURIComponent(name)}`;

/** A map not made yet: its first note makes it. */
const blankMap = (project: string, name: string): MapView => ({
  id: 0,
  project,
  name,
  rev: 0,
  seen: 0,
  notes: [],
  frames: [],
  links: [],
  changes: [],
});

const removing = (ids: number[]) => ids.map((id): MapEdit => ({ op: "remove", id }));
const restoring = (ids: number[]) => ids.map((id): MapEdit => ({ op: "restore", id }));

/** A row at the foot of a picker, under its choices. */
const footRow =
  "flex min-h-10 w-full items-center gap-2.5 rounded-sm px-2.5 text-left text-dim hover:bg-line hover:text-foreground pointer-coarse:min-h-12 [&>svg]:size-4";

/** Deleting and bringing back a map, from wherever the page is; what was deleted stays reachable. */
export type Deleting = {
  deleted: MapSummary[];
  notice: React.ReactNode;
  remove: () => void;
  bringBack: (map?: MapSummary) => void;
};

export function MapsPage(route: { project?: string; name?: string }) {
  const list = useMapList();
  const first = (!route.project || !route.name) && list.data ? firstMap(list.data) : undefined;
  const { project, name } = first ?? route;
  const deleted = useQuery({
    queryKey: keys.deletedMaps,
    queryFn: async () => (await client.listMaps({ deleted: true })).maps,
  });
  const [location, navigate] = useLocation();
  // The map deleted last, and the page it left the person on, where the line offers it back.
  const [gone, setGone] = useState<{ map: MapSummary; on: string } | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const here =
    project && name
      ? deleted.data?.find((m) => m.project === project && m.name === name)
      : undefined;

  /** On to another map, of the same project when it has one, saying what was deleted. */
  function leave(map: MapSummary) {
    const others = (list.data ?? []).filter((m) => m.id !== map.id);
    const to = others.find((m) => m.project === map.project) ?? others[0];
    const on = to ? mapHref(to.project, to.name) : "/maps";
    setGone({ map, on });
    setSaid(null);
    navigate(on, { replace: true });
  }
  // The open map was deleted, here or elsewhere.
  useEffect(() => {
    if (here) leave(here);
  }, [here?.id]);

  async function remove() {
    if (!project || !name) return;
    try {
      const map = await client.deleteMap({ project, map: name });
      leave(map);
      void queryClient.invalidateQueries({ queryKey: keys.maps });
    } catch (error) {
      setSaid(describe(error).message);
    }
  }

  async function bringBack(map = gone?.map) {
    if (!map) return;
    try {
      await client.undeleteMap({ project: map.project, map: map.name });
      setGone(null);
      // Both lists anew first, so the map is not still taken for deleted when it opens.
      await queryClient.invalidateQueries({ queryKey: keys.maps });
      navigate(mapHref(map.project, map.name));
    } catch (error) {
      setSaid(describe(error).message);
    }
  }

  // Only while it is still deleted: it may have been brought back elsewhere.
  const shown =
    gone &&
    decodeURI(location) === decodeURI(gone.on) &&
    deleted.data?.some((m) => m.id === gone.map.id)
      ? gone.map
      : undefined;
  const notice = said ?? (shown && <GoneLine map={shown} bringBack={() => void bringBack()} />);
  const deleting: Deleting = {
    deleted: deleted.data ?? [],
    notice,
    remove: () => void remove(),
    bringBack: (map) => void bringBack(map),
  };

  // With no map yet, the person picks a project, then names the map.
  const [making, setMaking] = useState(false);
  const projects = useProjects();
  const projectNames = projects.data?.map((p) => p.name) ?? [];
  const deck = useDeck();

  // Where no map is open, ⇧U still brings back the one just deleted, and n makes one.
  useKeys((event, inText) => {
    if ((project && name) || making || inText) return;
    if (event.key === "n" && !event.shiftKey && !event.ctrlKey && !event.metaKey) {
      event.preventDefault();
      setMaking(true);
      return;
    }
    if (mapActionFor(event, inText)?.type !== "undeleteMap") return;
    event.preventDefault();
    void bringBack();
  });

  // Draw the first map on the same commit that gives it its own address.
  useLayoutEffect(() => {
    if (first) navigate(mapHref(first.project, first.name), { replace: true });
  }, [first, navigate]);

  // Until leave() has moved on from a deleted map.
  if (here) return <PageShape />;
  if (!project || !name) {
    if (list.isPending) return <PageShape />;
    return (
      <div className="relative flex flex-1 flex-col justify-center gap-3 bg-stage px-8 text-[15px]">
        <p className="text-xl font-medium">No maps yet.</p>
        <p className="max-w-[52ch] leading-normal text-dim">
          A map is a canvas of notes, pictures and clips for a project. Tell an agent to put
          something on one, such as "put the boss ideas on a map called boss-fight": it uses{" "}
          <code className="font-mono text-[13px]">showby map</code>, and the map shows here. Or make
          one yourself:
        </p>
        <span className="text-sm">
          <KeyPair keys={["n"]} onClick={() => setMaking(true)}>
            <span className="underline decoration-dim underline-offset-2">Make a map</span>
          </KeyPair>
        </span>
        {deleting.deleted.length > 0 && (
          <div className="mt-2 flex max-w-[52ch] flex-col gap-1">
            <p className="text-xs text-dim">Deleted</p>
            {deleting.deleted.map((m) => (
              <button
                key={m.id}
                type="button"
                onClick={() => deleting.bringBack(m)}
                className="flex min-h-10 items-center gap-2.5 rounded-sm text-left hover:text-foreground pointer-coarse:min-h-11"
              >
                <span className="min-w-0 flex-1 truncate">{`${m.project}/${m.name}`}</span>
                <span className="shrink-0 font-mono text-xs text-dim">Bring back</span>
              </button>
            ))}
          </div>
        )}
        {notice && <Status>{notice}</Status>}
        {making && (
          <MakeMap
            projects={projectNames}
            maps={[]}
            deleted={deleting.deleted}
            sheet={deck}
            onOpen={(p, n) => {
              setMaking(false);
              navigate(mapHref(p, n));
            }}
            onBringBack={(m) => {
              setMaking(false);
              deleting.bringBack(m);
            }}
            onClose={() => setMaking(false)}
          />
        )}
      </div>
    );
  }
  return (
    <MapScreen
      key={`${project}/${name}`}
      project={project}
      name={name}
      maps={list.data ?? []}
      projects={projectNames}
      deleting={deleting}
    />
  );
}

/** "You deleted game/boss. ⇧U Bring it back" */
function GoneLine({ map, bringBack }: { map: MapSummary; bringBack: () => void }) {
  const by = map.deleted && byWord(map.deleted.by);
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <span>
        {by === "you" ? "You" : by} deleted{" "}
        <span className="font-mono">{`${map.project}/${map.name}`}</span>. Nothing on it is lost.
      </span>
      <KeyPair keys={[...MAP_KEYS.undeleteMap]} onClick={bringBack}>
        <span className="underline decoration-dim underline-offset-2">Bring it back</span>
      </KeyPair>
    </span>
  );
}

/** The line saying what just happened, at the bottom left of the map. */
function Status({ children }: { children: React.ReactNode }) {
  return (
    <div
      role="status"
      className="absolute bottom-3 left-3 max-w-[min(640px,calc(100%-24px))] rounded-md border border-line bg-raised px-3 py-2 text-[13px] leading-snug pointer-coarse:[&_button]:min-h-11"
    >
      {children}
    </div>
  );
}

function MapScreen({
  project,
  name,
  maps,
  projects,
  deleting,
}: {
  project: string;
  name: string;
  maps: MapSummary[];
  projects: string[];
  deleting: Deleting;
}) {
  const query = useQuery(mapQuery(project, name));
  // Renamed, here or elsewhere: its old name finds it, and the page moves to the new one.
  const [, navigate] = useLocation();
  const map = query.data;
  useLayoutEffect(() => {
    if (map && (map.name !== name || map.project !== project)) {
      queryClient.setQueryData(keys.map(map.project, map.name), map);
      navigate(mapHref(map.project, map.name), { replace: true });
    }
  }, [map, project, name, navigate]);
  if (query.isPending) return <PageShape />;
  const loaded = { maps, projects, deleting };
  if (query.data) return <Loaded map={query.data} {...loaded} />;
  if (query.error instanceof ShowbyError && query.error.code === "not_found") {
    return <Loaded map={blankMap(project, name)} {...loaded} />;
  }
  if (query.isError) {
    return (
      <div className="flex flex-1 flex-col justify-center gap-3 bg-stage px-8 text-[15px]">
        <p className="text-xl font-medium">There is no map {`${project}/${name}`}.</p>
        <p className="text-dim">{describe(query.error).message}</p>
        <Link href="/maps" className="underline decoration-dim underline-offset-2">
          Open another map
        </Link>
      </div>
    );
  }
  return null;
}

function Loaded({
  map,
  maps,
  projects,
  deleting,
}: {
  map: MapView;
  maps: MapSummary[];
  projects: string[];
  deleting: Deleting;
}) {
  const deck = useDeck();
  const [, navigate] = useLocation();
  const room = useRef<HTMLDivElement>(null);
  const size = useSize(room);
  const world = useRef<HTMLDivElement>(null);
  const reading = useRef<HTMLButtonElement>(null);
  const mover = useMapPlace(world, reading);
  const { place, set: setPlace } = mover;
  const mid = { x: size.width / 2, y: size.height / 2 };
  const [selected, setSelected] = useState<number[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [picker, setPicker] = useState<
    "frame" | "map" | "new" | "rename" | "more" | "color" | null
  >(null);
  const [linking, setLinking] = useState<number | null>(null);
  const [moving, setMoving] = useState<Map<number, { x: number; y: number }>>(new Map());
  const [looked, setLooked] = useState<number | null>(null);
  // The changes column opens on a second click, and this device remembers it open.
  const [column, setColumn] = useState(() => kept(COLUMN) === "open");
  // A picture being sized by its corner, the box being drawn to select, the search, and on the
  // phone whether taps add to the selection.
  const [sizing, setSizing] = useState<{ id: number; w: number } | null>(null);
  const [boxing, setBoxing] = useState<Box | null>(null);
  const [search, setSearch] = useState<{ q: string; at: number } | null>(null);
  const [several, setSeveral] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  // Pictures and clips to add, chosen from the device: how a phone, with no drop or paste, adds one.
  const adding = useRef<HTMLInputElement>(null);
  const { message, setMessage, send, see, undo, redo } = useMapEdits(map, () => {
    setMoving(new Map());
    setSizing(null);
  });

  // While a picture is sized, it is drawn at the new width.
  const drawn = useMemo(
    () =>
      sizing
        ? { ...map, notes: map.notes.map((n) => (n.id === sizing.id ? { ...n, w: sizing.w } : n)) }
        : map,
    [map, sizing],
  );
  const layout = useMapLayout(drawn, world, moving);
  const { notes, frames, byId, noteBox, frameBox, boxOf, frameBoxes, bounds } = layout;
  const changes = map.changes;
  const nextChange = looked !== null && changes[0]?.rev === looked ? changes[1] : changes[0];

  // Fitted once the room has a size. A phone opens on the first change, large enough to read.
  useLayoutEffect(() => {
    if (place || size.width <= 0) return;
    const first = changes[0] && byId.get(changes[0].item);
    if (!deck || !first) {
      setPlace(fit(bounds, size));
      return;
    }
    const box = boxOf(first);
    const scale = 0.67;
    // Its whole frame from the left, clear of the edge marks, when it fits; else the change in
    // the middle.
    const frame = first.kind === "note" ? frameBoxes.find((f) => f.id === first.frame) : undefined;
    setPlace({
      x: Math.round(
        frame && frame.w * scale + EDGE < size.width
          ? EDGE - frame.x * scale
          : size.width / 2 - (box.x + box.w / 2) * scale,
      ),
      y: Math.round(
        frame && frame.h * scale < size.height
          ? 22 - frame.y * scale
          : size.height / 2 - (box.y + box.h / 2) * scale,
      ),
      scale,
    });
    setLooked(changes[0]!.rev);
    setSelected([first.id]);
  }, [size.width, size.height, place, bounds]);
  const view = place ?? { x: 0, y: 0, scale: 1 };

  // The box being written in stays in sight, also when a phone's keyboard takes half the screen.
  useLayoutEffect(() => {
    if (!editor || !place || size.height <= 0) return;
    const words = editor.kind === "words";
    const box = { x: editor.x, y: editor.y, w: words ? editor.w : 240, h: words ? 96 : 32 };
    const next = bringInto(place, box, size, 16);
    if (next.x !== place.x || next.y !== place.y) setPlace(next);
  }, [editor?.x, editor?.y, editor?.kind, size.width, size.height]);

  const primary = selected[0];
  const chosen = primary === undefined ? undefined : byId.get(primary);
  const media = chosen?.kind === "note" && chosen.file && !chosen.removed ? chosen : undefined;
  const link = map.links.find((l) => l.id === primary);
  const liveNotes = selected.flatMap((id) => {
    const item = byId.get(id);
    return item?.kind === "note" && !item.removed ? [item] : [];
  });
  const found = useMemo(() => (search ? findOnMap(map, search.q) : []), [map, search?.q]);

  /** What moves with the selection, from where: a frame takes its notes along. */
  function moversOf(ids: number[]): Mover[] {
    return ids.flatMap((id) => {
      const item = byId.get(id);
      if (!item || item.removed) return [];
      if (item.kind === "note" && item.frame !== undefined && ids.includes(item.frame)) return [];
      const inside = item.kind === "frame" ? notes.filter((n) => n.frame === item.id) : [];
      return [item, ...inside].map((i) => ({ id: i.id, ...boxOf(i) }));
    });
  }

  /** Moves what was dragged or nudged, from `from` to where `at` has it, as one change. */
  function commit(from: Mover[], at: Map<number, { x: number; y: number }>) {
    const edits: MapEdit[] = [];
    const back: MapEdit[] = [];
    for (const m of from) {
      const to = at.get(m.id);
      const item = byId.get(m.id);
      if (!to || !item) continue;
      // A frame's notes go with it.
      if (item.kind === "note" && from.some((o) => o.id === item.frame)) continue;
      const [x, y] = [Math.round(to.x), Math.round(to.y)];
      if (item.kind === "frame") {
        edits.push({ op: "move", id: m.id, x, y });
        back.push({ op: "move", id: m.id, x: Math.round(m.x), y: Math.round(m.y) });
        continue;
      }
      const inside = frameAt(frameBoxes, { x: x + item.w / 2, y: y + noteBox(item).h / 2 });
      const stays =
        item.frame !== undefined &&
        frameBoxes.some((f) => f.id === item.frame && inside?.id === f.id);
      const frame = stays ? item.frame! : (inside?.id ?? null);
      edits.push({ op: "move", id: m.id, x, y, frame });
      back.push({ op: "move", id: m.id, x: item.x, y: item.y, frame: item.frame ?? null });
    }
    if (edits.length > 0) void send(edits, () => back);
    else setMoving(new Map());
  }

  function select(ids: number[], into = true) {
    setSelected(ids);
    const item = ids[0] === undefined ? undefined : byId.get(ids[0]);
    const at = mover.goal();
    if (!into || !item || !at) return;
    mover.glideTo(bringInto(at, boxOf(item), size), mid);
  }

  /** Select what an edit just added, and bring it into view. */
  function show(done: { ids: number[]; map: MapView } | null) {
    const added = done && done.map.notes.find((n) => n.id === done.ids[0]);
    const at = mover.now();
    if (!added || !at) return;
    setSelected(done.ids);
    setPlace(bringInto(at, { x: added.x, y: added.y, w: added.w, h: added.h }, size));
  }

  function pickChange(change: MapChange) {
    setLooked(change.rev);
    select([change.item]);
  }

  function goToChange() {
    const first = changes[0];
    if (!first) {
      setMessage("Nothing changed since you looked.");
      return;
    }
    if (looked === first.rev) void see(first.rev);
    const target = looked === first.rev ? changes[1] : first;
    if (!target) {
      setLooked(null);
      setSelected([]);
      return;
    }
    pickChange(target);
  }

  // A free spot near the middle of the view, in map units, for what is added with nothing selected.
  const middle = (w = 196, h = 80, also: Box[] = []) =>
    freeSpot(
      { w, h },
      {
        x: Math.round((size.width / 2 - view.x) / view.scale - w / 2),
        y: Math.round((size.height / 2 - view.y) / view.scale - h / 2),
      },
      [...notes.map(noteBox), ...frameBoxes, ...also],
    );

  function startAdd() {
    const below = chosen?.kind === "note" && !chosen.removed ? chosen : undefined;
    const box = below && noteBox(below);
    setEditor({
      kind: "words",
      text: "",
      w: 196,
      ...(box ? { x: box.x, y: box.y + box.h + 24, below: below.id } : middle()),
    });
  }

  function startEdit(item: MapNote | MapFrame) {
    if (item.kind === "frame") {
      const box = frameBox(item);
      setEditor({ kind: "title", id: item.id, text: item.title, x: box.x, y: box.y });
    } else if (item.file) {
      const box = noteBox(item);
      setEditor({
        kind: "title",
        id: item.id,
        caption: true,
        text: item.caption ?? "",
        x: box.x,
        y: box.y + box.h + 6,
      });
    } else {
      const box = noteBox(item);
      setEditor({
        kind: "words",
        id: item.id,
        text: item.text ?? "",
        x: box.x,
        y: box.y,
        w: item.w,
      });
    }
  }

  async function keep(next: Editor) {
    setEditor(null);
    const text = next.text.trim();
    if (next.kind === "title" && next.caption) {
      const was = (byId.get(next.id!) as MapNote).caption ?? "";
      if (was !== text)
        await send([{ op: "edit", id: next.id!, caption: text }], () => [
          { op: "edit", id: next.id!, caption: was },
        ]);
      return;
    }
    if (!text) return;
    if (next.kind === "words" && next.id === undefined) {
      const placed = next.below === undefined ? { x: next.x, y: next.y } : { below: next.below };
      show(await send([{ op: "add", text, ...placed }], removing, restoring));
    } else if (next.kind === "words") {
      const was = byId.get(next.id!) as MapNote;
      if (was.text === text) return;
      await send([{ op: "edit", id: next.id!, text }], () => [
        { op: "edit", id: next.id!, text: was.text ?? "" },
      ]);
    } else if (next.id === undefined) {
      const done = await send(
        [
          {
            op: "frame",
            title: text,
            ...(next.notes?.length ? { notes: next.notes } : { x: next.x, y: next.y }),
          },
        ],
        (ids) => [
          ...(next.notes ?? []).flatMap((id): MapEdit[] => {
            const was = byId.get(id) as MapNote;
            return [{ op: "move", id, x: was.x, y: was.y, frame: was.frame ?? null }];
          }),
          { op: "remove", id: ids[0]! },
        ],
        (ids) => [
          { op: "restore", id: ids[0]! },
          ...(next.notes ?? []).map((id): MapEdit => {
            const was = byId.get(id) as MapNote;
            return { op: "move", id, x: was.x, y: was.y, frame: ids[0]! };
          }),
        ],
      );
      if (done) setSelected([done.ids[0]!]);
    } else {
      const was = byId.get(next.id)!;
      const old = was.kind === "frame" ? was.title : (was as MapNote).file?.name;
      if (old === text) return;
      await send([{ op: "edit", id: next.id, title: text }], () => [
        { op: "edit", id: next.id!, title: old ?? "" },
      ]);
    }
  }

  async function addFiles(list: FileList | File[], at?: { x: number; y: number }) {
    const files = [...list].filter((f) => /^(image|video)\//.test(f.type));
    if (files.length === 0) {
      setMessage("A map shows pictures and clips. Put other files in an ask.");
      return;
    }
    setMessage(`Sending ${files.length === 1 ? files[0]!.name : `${files.length} files`}…`);
    try {
      const inputs = await Promise.all(files.map(upload));
      const near = chosen?.kind === "note" && !chosen.removed ? chosen.id : undefined;
      const placed: Box[] = [];
      await send(
        inputs.map((input, i): MapEdit => {
          if (at) return { op: "add", file: input, x: at.x + i * 264, y: at.y };
          if (near !== undefined) return { op: "add", file: input, near };
          // As the core sizes it: 240 wide, the picture's shape, and its name under it.
          const shape = input.width && input.height ? input.height / input.width : 0.5625;
          const ratio = Math.min(1.5, Math.max(0.3, shape));
          const w = ratio > 1 ? 196 : 240;
          const h = Math.round(w * ratio) + 46;
          const box = { ...middle(w, h, placed), w, h };
          placed.push(box);
          return { op: "add", file: input, x: box.x, y: box.y };
        }),
        removing,
        restoring,
      ).then(show);
    } catch (error) {
      setMessage(describe(error).message);
    }
  }

  async function replace(list: FileList | null) {
    const picked = list?.[0];
    if (!media || !picked) return;
    try {
      const was = media.file!;
      const next = await upload(picked);
      await send([{ op: "edit", id: media.id, file: next }], () => [
        { op: "edit", id: media.id, file: fileInput(was) },
      ]);
    } catch (error) {
      setMessage(describe(error).message);
    }
  }

  /** Whether an id is a live note, frame or link, or a removed one. */
  const gone = (id: number) => {
    const item = byId.get(id) ?? map.links.find((l) => l.id === id);
    return item ? item.removed === true : undefined;
  };

  function remove() {
    const ids = selected.filter((id) => gone(id) === false);
    if (ids.length === 0) return;
    // They stay selected, drawn as ghosts, so u brings them back.
    void send(
      ids.map((id) => ({ op: "remove", id })),
      () => ids.map((id) => ({ op: "restore", id })),
    );
  }

  function restore() {
    const chosenGone = selected.filter((id) => gone(id) === true);
    const last = changes.toReversed().find((c) => c.what === "removed" && gone(c.item));
    const ids = chosenGone.length > 0 ? chosenGone : last ? [last.item] : [];
    if (ids.length === 0) return;
    void send(
      ids.map((id) => ({ op: "restore", id })),
      () => ids.map((id) => ({ op: "remove", id })),
    );
    setSelected(ids);
  }

  function linkUp(from: number, to: number) {
    setLinking(null);
    if (from === to) return;
    void send([{ op: "link", from, to }], (ids) => [{ op: "unlink", id: ids[0]! }], restoring);
  }

  function moveTo(frame: number | null) {
    setPicker(null);
    if (liveNotes.length === 0) return;
    void send(
      liveNotes.map((n) => ({ op: "move", id: n.id, frame })),
      () =>
        liveNotes.map((n) => ({ op: "move", id: n.id, x: n.x, y: n.y, frame: n.frame ?? null })),
    );
  }

  /** A copy of each selected note beside it, in its frame, without its links. */
  async function duplicate() {
    if (liveNotes.length === 0) return;
    const done = await send(
      liveNotes.map((n): MapEdit => {
        const words = n.file
          ? { file: fileInput(n.file), w: n.w, ...(n.caption ? { caption: n.caption } : {}) }
          : { text: n.text ?? "" };
        return { op: "add", near: n.id, ...words };
      }),
      removing,
      restoring,
    );
    if (done) select(done.ids);
  }

  /** A picture or clip to width `w`; it keeps its shape. */
  function resize(note: MapNote | MapFrame | undefined, w: number) {
    if (note?.kind !== "note" || !note.file || mediaWidth(w) === note.w) return setSizing(null);
    void send([{ op: "edit", id: note.id, w: mediaWidth(w) }], () => [
      { op: "edit", id: note.id, w: note.w },
    ]);
  }

  /** The selected frame to `color`, with undo. */
  function recolor(color: FrameColor) {
    setPicker(null);
    if (chosen?.kind !== "frame" || chosen.removed || chosen.color === color) return;
    const [id, was] = [chosen.id, chosen.color];
    void send([{ op: "edit", id, color }], () => [{ op: "edit", id, color: was }]);
  }

  async function renameTo(to: string) {
    setPicker(null);
    try {
      const renamed = await client.renameMap({ project: map.project, map: map.name, to });
      void queryClient.invalidateQueries({ queryKey: keys.maps });
      navigate(mapHref(renamed.project, renamed.name), { replace: true });
    } catch (error) {
      setMessage(describe(error).message);
    }
  }

  /** On to the next or previous find, bringing it into view. */
  function stepFind(by: number, q = search?.q ?? "") {
    const all = findOnMap(map, q);
    const at = all.length
      ? ((((search?.q === q ? search.at : -1) + by) % all.length) + all.length) % all.length
      : 0;
    setSearch({ q, at });
    if (all[at] !== undefined) select([all[at]!]);
  }

  // Arrow steps gather while keys repeat, then go as one move.
  const nudged = useRef<{ timer: ReturnType<typeof setTimeout>; from: Mover[] } | null>(null);
  function nudge(dx: number, dy: number) {
    const from = nudged.current?.from ?? moversOf(selected);
    if (from.length === 0) {
      const at = mover.goal() ?? view;
      setPlace({ ...at, x: at.x - dx * 2, y: at.y - dy * 2 });
      return;
    }
    const next = new Map(moving);
    for (const m of from) {
      const at = next.get(m.id) ?? m;
      next.set(m.id, { x: at.x + dx, y: at.y + dy });
    }
    setMoving(next);
    if (nudged.current) clearTimeout(nudged.current.timer);
    nudged.current = {
      from,
      timer: setTimeout(() => {
        nudged.current = null;
        commit(from, next);
      }, 350),
    };
  }

  /** What the phone's More sheet offers for the selection, as the desk's keys do. */
  function phoneActions(): { label: string; act: () => void }[] {
    const run = (label: string, action: MapAction) => ({
      label,
      act: () => {
        setPicker(null);
        act(action);
      },
    });
    const n = liveNotes.length;
    const some = n > 1 ? ` ${n} notes` : "";
    const removed = selected.some((id) => gone(id) === true);
    // With several selected, only what acts on all of them; remove takes links and frames too.
    const live = selected.filter((id) => gone(id) === false).length;
    const one = selected.length === 1;
    return [
      ...(removed ? [run("Bring back", { type: "restore" })] : []),
      ...(one && link && !link.removed
        ? [
            run("Turn the arrow around", { type: "reverse" }),
            run("Remove the link", { type: "remove" }),
          ]
        : []),
      ...(one && chosen?.kind === "frame" && !chosen.removed
        ? [
            run("Rename the frame", { type: "edit" }),
            run("Change its colour", { type: "color" }),
            run("Remove the frame", { type: "remove" }),
          ]
        : []),
      ...(one && n === 1 && !media ? [run("Edit the words", { type: "edit" })] : []),
      ...(one && media
        ? [
            run("Open full size", { type: "open" }),
            run(media.caption ? "Change the caption" : "Add a caption", { type: "edit" }),
            run("Larger", { type: "resize", by: 1 }),
            run("Smaller", { type: "resize", by: -1 }),
            run("Download", { type: "download" }),
            run("Replace the file", { type: "replace" }),
          ]
        : []),
      ...(one && n === 1 ? [run("Link it to another note", { type: "link" })] : []),
      ...(n > 0
        ? [
            run(`Duplicate${some}`, { type: "duplicate" }),
            run(`Frame around${some || " it"}`, { type: "frameAround" }),
            run(`Move${some} to a frame`, { type: "toFrame" }),
          ]
        : []),
      ...(one && n === 1 ? [run("Remove", { type: "remove" })] : []),
      ...(!one && live > 0 ? [run(`Remove the ${live} selected`, { type: "remove" })] : []),
      // The desk drops or pastes them; a phone chooses them.
      {
        label: n === 1 ? "Add a picture or clip beside it" : "Add a picture or clip",
        act: () => {
          setPicker(null);
          adding.current?.click();
        },
      },
      // The map's own rows when nothing is selected, so an item's sheet stays short.
      ...(selected.length === 0 && changes.length > 0
        ? [run("Mark all changes seen", { type: "seenAll" })]
        : []),
      ...(selected.length === 0 && map.rev > 0
        ? [run("Rename the map", { type: "renameMap" })]
        : []),
    ];
  }

  function act(action: MapAction): boolean {
    const order = readingOrder(map);
    switch (action.type) {
      case "add":
        startAdd();
        return true;
      case "edit":
        if (chosen && !chosen.removed) startEdit(chosen);
        return !!chosen;
      case "open":
        if (linking !== null && primary !== undefined) linkUp(linking, primary);
        else if (media) stage?.openFull(0);
        else if (chosen && !chosen.removed) startEdit(chosen);
        return true;
      case "play":
        if (media?.file?.kind !== "clip" || !stage) return false;
        stage.transport.toggle();
        return true;
      case "link":
        if (chosen?.kind !== "note" || chosen.removed) return false;
        setLinking(chosen.id);
        return true;
      case "reverse":
        if (selected.length !== 1 || !link || link.removed) return false;
        void send([{ op: "link", from: link.to, to: link.from }], () => [
          { op: "link", from: link.from, to: link.to },
        ]);
        return true;
      case "color":
        if (chosen?.kind !== "frame" || chosen.removed) return false;
        setPicker("color");
        return true;
      case "toFrame":
        if (liveNotes.length === 0) return false;
        setPicker("frame");
        return true;
      case "duplicate":
        void duplicate();
        return liveNotes.length > 0;
      case "resize":
        if (!media) return false;
        resize(media, stepWidth(media.w, action.by));
        return true;
      case "search":
        setSearch({ q: search?.q ?? "", at: 0 });
        return true;
      case "renameMap":
        if (map.rev === 0) return false;
        setPicker("rename");
        return true;
      case "frameAround": {
        const ids = selected.filter((id) => byId.get(id)?.kind === "note");
        const first = ids[0] === undefined ? undefined : noteBox(byId.get(ids[0]) as MapNote);
        setEditor({
          kind: "title",
          text: "",
          notes: ids,
          ...(first ? { x: first.x - PAD, y: first.y - TOP } : middle()),
        });
        return true;
      }
      case "remove":
        remove();
        return true;
      case "restore":
        restore();
        return true;
      case "undo":
        void undo();
        return true;
      case "redo":
        void redo();
        return true;
      case "nextChange":
        goToChange();
        return true;
      case "seenAll":
        if (changes.length > 0) void see();
        setLooked(null);
        return true;
      case "tab": {
        if (order.length === 0) return true;
        const at = order.findIndex((n) => n.id === primary);
        const next =
          at < 0
            ? action.by > 0
              ? 0
              : order.length - 1
            : (at + action.by + order.length) % order.length;
        select([order[next]!.id]);
        return true;
      }
      case "selectNone":
        if (linking !== null) setLinking(null);
        else if (several) setSeveral(false);
        else setSelected([]);
        return true;
      case "nudge":
        nudge(action.dx, action.dy);
        return true;
      case "zoom": {
        const at = mover.goal() ?? view;
        mover.glideTo(zoomAt(at, stepScale(at.scale, action.by), mid), mid);
        return true;
      }
      case "fit":
        mover.glideTo(fit(bounds, size), mid);
        return true;
      case "openMap":
        setPicker("map");
        return true;
      case "deleteMap":
        if (map.rev === 0) return false;
        deleting.remove();
        return true;
      case "undeleteMap":
        deleting.bringBack();
        return true;
      case "download":
        if (!media) return false;
        window.location.assign(client.mapFileUrl(map.id, media.id));
        return true;
      case "replace":
        if (!media) return false;
        file.current?.click();
        return true;
      case "column":
        remember(COLUMN, column ? null : "open");
        setColumn(!column);
        return true;
      case "menu":
      case "rail":
      case "keys":
        return false;
    }
  }

  // The selected picture or clip, as a one-file ask, so it plays and opens as a take does.
  const ask = useMemo(() => (media ? mediaAsk(map, media) : null), [map, media]);

  useKeys((event, inText) => {
    if (editor || picker || search || stage?.full != null) return;
    const action = mapActionFor(event, inText);
    if (!action) return;
    if (action.type === "play" && event.repeat) return;
    if (act(action)) event.preventDefault();
  });

  // A picture or a clip pasted anywhere on the page goes on the map.
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (event.target instanceof Element && event.target.closest("textarea, input")) return;
      const files = event.clipboardData?.files;
      if (files && files.length > 0) {
        event.preventDefault();
        void addFiles(files);
      }
    };
    addEventListener("paste", paste);
    return () => removeEventListener("paste", paste);
  });

  const { handlers, toMap } = useMapGestures({
    room,
    ready: place !== null,
    place: mover,
    setMoving,
    grab(id, shift) {
      const item = byId.get(id) ?? map.links.find((l) => l.id === id);
      if (!item) return null;
      if (linking !== null && item.kind === "note") {
        linkUp(linking, id);
        return false;
      }
      if (shift || several) {
        setSelected(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
        return false;
      }
      const ids = selected.includes(id) ? selected : [id];
      if (!selected.includes(id)) setSelected([id]);
      return item.kind === "link" ? null : moversOf(ids);
    },
    drop: (from) => commit(from, moving),
    tap() {
      if (several) return;
      setSelected([]);
      setLinking(null);
    },
    boxed(box, done) {
      setBoxing(done ? null : box);
      if (!done || !box) return;
      const inside = notes.filter((n) => {
        const b = noteBox(n);
        return b.x < box.x + box.w && box.x < b.x + b.w && b.y < box.y + box.h && box.y < b.y + b.h;
      });
      setSelected([...new Set([...selected, ...inside.map((n) => n.id)])]);
    },
    held(id, at) {
      if (linking !== null || several || editor) return;
      // On the empty map: a note there. On an item: what can be done to it.
      if (id === undefined) {
        setSelected([]);
        setEditor({ kind: "words", text: "", x: Math.round(at.x), y: Math.round(at.y), w: 196 });
        return;
      }
      if (!selected.includes(id)) setSelected([id]);
      setPicker("more");
    },
    sized(id, w, done) {
      if (!done) setSizing(w === null ? null : { id, w: mediaWidth(w) });
      else if (w === null) setSizing(null);
      // The stored note, not the one drawn at the dragged width.
      else
        resize(
          map.notes.find((n) => n.id === id),
          w,
        );
    },
  });

  const stage = useMaybeStage(ask);

  const looking = changes.find((c) => c.rev === looked);
  const counts = `${notes.length} notes · ${frames.length} frames · ${map.links.filter((l) => !l.removed).length} links`;

  const canvas = (
    <div
      ref={room}
      role="application"
      aria-label={`Map ${map.project}/${map.name}`}
      className="map-room relative min-h-0 flex-1 touch-none overflow-hidden bg-background select-none [-webkit-touch-callout:none]"
      {...handlers}
      onDoubleClick={(event) => {
        const id = itemAt(event.target as HTMLElement);
        if (id !== undefined) {
          const item = byId.get(id);
          if (item && !item.removed && !(item.kind === "note" && item.file)) startEdit(item);
          return;
        }
        const at = toMap(event.clientX, event.clientY);
        setEditor({ kind: "words", text: "", x: Math.round(at.x), y: Math.round(at.y), w: 196 });
      }}
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        if (event.dataTransfer.files.length > 0)
          void addFiles(event.dataTransfer.files, toMap(event.clientX, event.clientY));
      }}
    >
      <MapWorld
        ref={world}
        map={drawn}
        layout={layout}
        view={view}
        selected={selected}
        moving={moving}
        stepping={looking}
        media={media?.id}
        stage={stage}
        deck={deck}
        found={new Set(found)}
      >
        {editor && (
          <EditorBox editor={editor} onKeep={(e) => void keep(e)} onDrop={() => setEditor(null)} />
        )}
        {boxing && (
          <div
            className="pointer-events-none absolute rounded-[4px] border border-key bg-key/8"
            style={{ left: boxing.x, top: boxing.y, width: boxing.w, height: boxing.h }}
          />
        )}
      </MapWorld>
      {search && (
        <MapSearch
          q={search.q}
          at={search.at}
          count={found.length}
          onType={(q) => stepFind(1, q)}
          onStep={(by) => stepFind(by)}
          onClose={() => setSearch(null)}
        />
      )}
      {!deck && !column && looking && (
        // With the column closed, the change stepped to is named here, as on the phone.
        <div className="absolute bottom-3 left-1/2 flex max-w-[min(720px,calc(100%-24px))] -translate-x-1/2 items-center gap-2.5 rounded-md bg-raised px-3 py-2 text-[13px] whitespace-nowrap shadow-[0_1px_3px_rgba(0,0,0,0.12)]">
          <ChangeChip n={changes.indexOf(looking) + 1} current />
          <span className="min-w-0 truncate">
            <ChangeWords change={looking} item={byId.get(looking.item)} />
          </span>
          <span className="min-w-0 truncate text-xs text-dim">
            {changeMeta(looking, map).join(" · ")}
          </span>
          <span className="ml-2 text-xs text-dim">
            <KeyPair keys={[MAP_KEYS.nextChange]} next onClick={goToChange}>
              Next
            </KeyPair>
          </span>
        </div>
      )}
      {deck && (
        <EdgeMarks
          changes={changes}
          byId={byId}
          box={boxOf}
          view={view}
          size={size}
          onPick={pickChange}
        />
      )}
      {(message || linking !== null || several || deleting.notice || map.rev === 0) && (
        <Status>
          {linking !== null ? (
            deck ? (
              `Tap the note to link #${linking} to.`
            ) : (
              `Link #${linking} to: click a note, or Tab to it and press ↵. Esc stops.`
            )
          ) : several ? (
            <span className="flex items-center gap-3">
              Tap notes to select them: {selected.length} selected.
              <button
                type="button"
                onClick={() => setSeveral(false)}
                className="underline decoration-dim underline-offset-2"
              >
                Done
              </button>
            </span>
          ) : (
            (message ??
            deleting.notice ?? (
              <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  <span className="font-mono">{`${map.project}/${map.name}`}</span> is empty. The
                  first note you add makes the map
                  {deck ? ": hold the map where it goes, or tap Note." : "."}
                </span>
                {!deck && (
                  <KeyPair keys={[MAP_KEYS.add]} onClick={startAdd}>
                    Add a note
                  </KeyPair>
                )}
              </span>
            ))
          )}
        </Status>
      )}
      {picker === "new" && (
        <MakeMap
          first={map.project}
          projects={projects}
          maps={maps}
          deleted={deleting.deleted}
          sheet={deck}
          onOpen={(p, n) => {
            setPicker(null);
            navigate(mapHref(p, n));
          }}
          onBringBack={(m) => {
            setPicker(null);
            deleting.bringBack(m);
          }}
          onClose={() => setPicker(null)}
        />
      )}
      {picker && picker !== "new" && (
        <Picker
          sheet={deck}
          title={
            picker === "frame"
              ? `Move ${liveNotes.length === 1 ? `#${liveNotes[0]!.id}` : `${liveNotes.length} notes`} to`
              : picker === "color"
                ? `A colour for ${chosen?.kind === "frame" ? chosen.title : "the frame"}`
                : picker === "rename"
                  ? `Rename ${map.project}/${map.name}`
                  : picker === "more"
                    ? selected.length > 1
                      ? `${selected.length} selected`
                      : primary === undefined
                        ? "The map"
                        : link
                          ? `The link from #${link.from} to #${link.to}`
                          : `#${primary} ${itemName(chosen)}`
                    : "Open a map"
          }
          keys={
            picker === "map"
              ? { n: () => setPicker("new"), R: () => setPicker("rename") }
              : undefined
          }
          options={
            picker === "rename"
              ? []
              : picker === "more"
                ? phoneActions()
                : picker === "color"
                  ? FRAME_COLORS.map((c) => ({
                      label: c,
                      swatch: hue(c),
                      meta: chosen?.kind === "frame" && chosen.color === c ? "now" : undefined,
                      act: () => recolor(c),
                    }))
                  : picker === "frame"
                    ? [
                        ...frames.map((f) => ({ label: f.title, act: () => moveTo(f.id) })),
                        ...(liveNotes.some((n) => n.frame !== undefined)
                          ? [{ label: "Out of its frame", act: () => moveTo(null) }]
                          : []),
                      ]
                    : [
                        ...maps.map((m) => ({
                          label: `${m.project}/${m.name}`,
                          meta: m.unseen ? `${m.unseen} new` : undefined,
                          act: () => {
                            setPicker(null);
                            navigate(mapHref(m.project, m.name));
                          },
                        })),
                        ...deleting.deleted.map((m, i) => ({
                          heading: i === 0 ? "Deleted: choose one to bring it back" : undefined,
                          label: `${m.project}/${m.name}`,
                          meta: m.deleted && `${byWord(m.deleted.by)}, ${relative(m.deleted.at)}`,
                          act: () => {
                            setPicker(null);
                            deleting.bringBack(m);
                          },
                        })),
                      ]
          }
          onClose={() => setPicker(null)}
          foot={
            picker === "more" ? (
              <PhoneTools
                act={(action) => {
                  setPicker(null);
                  act(action);
                }}
                several={() => {
                  setPicker(null);
                  setSeveral(true);
                }}
              />
            ) : picker === "rename" ? (
              <NewMap
                project={map.project}
                from={map.name}
                maps={maps}
                deleted={deleting.deleted}
                onOpen={(n) => void renameTo(n)}
                onBringBack={() => {}}
              />
            ) : (
              picker === "map" && (
                <>
                  <button type="button" onClick={() => setPicker("new")} className={footRow}>
                    <Plus />
                    <span className="min-w-0 flex-1 truncate">New map, in any project</span>
                    <Key>n</Key>
                  </button>
                  {map.rev > 0 && (
                    <button type="button" onClick={() => setPicker("rename")} className={footRow}>
                      <Pencil />
                      <span className="min-w-0 flex-1 truncate">
                        Rename <span className="font-mono">{`${map.project}/${map.name}`}</span>
                      </span>
                      <span className="flex gap-1">
                        {MAP_KEYS.renameMap.map((k) => (
                          <Key key={k}>{k}</Key>
                        ))}
                      </span>
                    </button>
                  )}
                  {map.rev > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setPicker(null);
                        deleting.remove();
                      }}
                      className={footRow}
                    >
                      <Trash2 />
                      <span className="min-w-0 flex-1 truncate">
                        Delete <span className="font-mono">{`${map.project}/${map.name}`}</span>
                      </span>
                      <span className="flex gap-1">
                        {MAP_KEYS.deleteMap.map((k) => (
                          <Key key={k}>{k}</Key>
                        ))}
                      </span>
                    </button>
                  )}
                </>
              )
            )
          }
        />
      )}
      <input
        ref={file}
        type="file"
        accept="image/*,video/*"
        className="hidden"
        onChange={(event) => {
          void replace(event.currentTarget.files);
          event.currentTarget.value = "";
        }}
      />
      <input
        ref={adding}
        type="file"
        accept="image/*,video/*"
        multiple
        className="hidden"
        onChange={(event) => {
          if (event.currentTarget.files) void addFiles([...event.currentTarget.files]);
          event.currentTarget.value = "";
        }}
      />
    </div>
  );

  const full = stage && <FullView stage={stage} />;

  if (deck) {
    return (
      <PhoneMap
        map={map}
        canvas={canvas}
        changes={changes}
        current={changes.find((c) => c.rev === looked) ?? nextChange}
        onStep={(by) => {
          // Forward from the first change marks it seen, as n does on the desk.
          if (by > 0 && looked === changes[0]?.rev) {
            goToChange();
            return;
          }
          const at = changes.findIndex((c) => c.rev === looked);
          const next = changes[(at + by + changes.length) % changes.length];
          if (next) pickChange(next);
        }}
        onNote={startAdd}
        onLink={() => act({ type: "link" })}
        onOpen={() => act({ type: "open" })}
        onMore={() => setPicker("more")}
        onPick={() => setPicker("map")}
        full={full}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1">
      <section aria-label="The map" className="flex min-w-0 flex-1 flex-col bg-background">
        <div className="flex h-11 shrink-0 items-center gap-1 pr-2 pl-3 text-[13px] whitespace-nowrap text-dim">
          <button
            type="button"
            onClick={() => setPicker("map")}
            title={`${map.project}/${map.name}: open or make a map (${MAP_KEYS.openMap})`}
            className="flex h-[30px] min-w-0 items-center gap-1 rounded-sm px-2 text-[14px] font-medium hover:bg-raised hover:text-foreground"
          >
            <span className="truncate">{map.name}</span>
            <ChevronDown className="size-3.5 shrink-0" />
          </button>
          <div className="ml-auto flex items-center gap-1">
            <button
              type="button"
              ref={reading}
              onClick={() => act({ type: "fit" })}
              title={`Zoom with the wheel, or out ${MAP_KEYS.zoomOut} and in ${MAP_KEYS.zoomIn}; fit the map ${MAP_KEYS.fit}`}
              className="flex h-[30px] items-center rounded-sm px-2 font-mono text-xs hover:bg-raised hover:text-foreground"
            >
              {`${Math.round(view.scale * 100)}%`}
            </button>
            <KeysFoot
              context={{ mode: "review", choices: 0, files: 0 }}
              groups={mapSheet()}
              quiet
            />
            <button
              type="button"
              onClick={() => act({ type: "column" })}
              title={`${column ? "Close" : "Open"} the changes (${MAP_KEYS.column})`}
              aria-label={`${column ? "Close" : "Open"} the changes, ${changes.length} unseen`}
              aria-expanded={column}
              className="flex h-[30px] items-center gap-2 rounded-sm px-2 hover:bg-raised hover:text-foreground"
            >
              {changes.length > 0 && (
                <>
                  <span className={DOT} />
                  {changes.length} {changes.length === 1 ? "change" : "changes"}
                </>
              )}
              {column ? (
                <PanelRightClose className="size-4" />
              ) : (
                <PanelRightOpen className="size-4" />
              )}
            </button>
          </div>
        </div>
        {canvas}
      </section>
      {column && (
        <Column
          map={map}
          byId={byId}
          chosen={chosen}
          link={link}
          count={selected.length}
          next={nextChange}
          selectChange={pickChange}
          act={act}
          stage={stage}
          counts={counts}
        />
      )}
      {full}
    </div>
  );
}

/** A stage for the selected picture or clip, new for each, so it starts fresh. */
function useMaybeStage(ask: Ask | null): StageState | null {
  const stage = useStage(ask ?? mediaAskPlaceholder);
  return ask ? stage : null;
}
