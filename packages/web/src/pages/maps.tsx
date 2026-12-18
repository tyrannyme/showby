// The Maps page: a project's canvas of notes, pictures and clips, edited by the person and by
// agents. What agents changed since the person looked stays marked until they have seen it.
import type {
  Ask,
  MapChange,
  MapEdit,
  MapFrame,
  MapNote,
  MapSummary,
  MapView,
} from "@showby/protocol";
import { MAPS } from "@showby/protocol";
import { useQuery } from "@tanstack/react-query";
import { cn } from "cn";
import { ChevronDown, ChevronLeft, ChevronRight, Link2, Maximize2, Play, Plus } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Link, Redirect, useLocation } from "wouter";
import { BarMenuButton, useOwnMenu } from "@/components/deck";
import { KeysFoot, useColumnWidth } from "@/components/desk";
import { FullView } from "@/components/full-view";
import { Key } from "@/components/key";
import { Note } from "@/components/note";
import { useKeys, useStage, type StageState } from "@/components/stage";
import { FileView, useTransportState } from "@/components/take";
import { client, servedFrom } from "@/lib/client";
import { describe, keys, queryClient, useMapList } from "@/lib/data";
import { bytes, clock, relative } from "@/lib/format";
import { MAP_KEYS, mapActionFor, mapSheet, type MapAction } from "@/lib/keys";
import {
  around,
  between,
  bringInto,
  byWord,
  changeMeta,
  fit,
  frameAt,
  freeSpot,
  itemName,
  linkedTo,
  readingOrder,
  spread,
  stepScale,
  zoomAt,
  type Box,
  type Place,
} from "@/lib/map-view";
import { sha256Hex } from "@/lib/sha256";
import { useDeck, useSize } from "@/lib/use-layout";

const PAD = MAPS.framePad;
const TOP = MAPS.frameTop;
/** The lane at each side of the phone's map where the marks for changes out of view sit. */
const EDGE = 28;
const mapHref = (project: string, name: string) =>
  `/maps/${encodeURIComponent(project)}/${encodeURIComponent(name)}`;

export function MapsPage({ project, name }: { project?: string; name?: string }) {
  const list = useMapList();
  if (!project || !name) {
    if (list.isPending) return null;
    const first = list.data?.find((m) => m.unseen > 0) ?? list.data?.[0];
    if (first) return <Redirect to={mapHref(first.project, first.name)} replace />;
    return (
      <div className="flex flex-1 flex-col justify-center gap-3 bg-stage px-8 text-[15px]">
        <p className="text-xl font-medium">No maps yet.</p>
        <p className="max-w-[52ch] leading-normal text-dim">
          A map is a canvas of notes, pictures and clips for a project. Tell an agent to put
          something on one, such as "put the boss ideas on a map called boss-fight": it uses{" "}
          <code className="font-mono text-[13px]">showby map</code>, and the map shows here.
        </p>
      </div>
    );
  }
  return (
    <MapScreen key={`${project}/${name}`} project={project} name={name} maps={list.data ?? []} />
  );
}

function MapScreen({ project, name, maps }: { project: string; name: string; maps: MapSummary[] }) {
  const query = useQuery({
    queryKey: keys.map(project, name),
    queryFn: () => client.getMap({ project, map: name }),
    retry: false,
  });
  if (query.isPending) return <div className="flex-1 bg-stage" />;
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
  return <Loaded map={query.data} maps={maps} />;
}

type Editor =
  | { kind: "words"; id?: number; text: string; x: number; y: number; w: number; below?: number }
  | { kind: "title"; id?: number; text: string; x: number; y: number; notes?: number[] };

type Gesture =
  | { kind: "pan"; sx: number; sy: number; from: Place; moved: boolean }
  | {
      kind: "item";
      id: number;
      frame: boolean;
      sx: number;
      sy: number;
      ox: number;
      oy: number;
      moved: boolean;
    }
  | { kind: "pinch"; d: number; cx: number; cy: number; from: Place };

function Loaded({ map, maps }: { map: MapView; maps: MapSummary[] }) {
  const deck = useDeck();
  const [, navigate] = useLocation();
  const room = useRef<HTMLDivElement>(null);
  const size = useSize(room);
  const [place, setPlace] = useState<Place | null>(null);
  const [selected, setSelected] = useState<number[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [picker, setPicker] = useState<"frame" | "map" | null>(null);
  const [linking, setLinking] = useState<number | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [moving, setMoving] = useState<Map<number, { x: number; y: number }>>(new Map());
  const [heights, setHeights] = useState<Map<number, number>>(new Map());
  const [looked, setLooked] = useState<number | null>(null);
  const undo = useRef<MapEdit[][]>([]);
  const gesture = useRef<Gesture | null>(null);
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const world = useRef<HTMLDivElement>(null);
  const file = useRef<HTMLInputElement>(null);
  const where = { project: map.project, map: map.name };

  const notes = map.notes.filter((n) => !n.removed);
  const frames = map.frames.filter((f) => !f.removed);
  const byId = new Map<number, MapNote | MapFrame>([
    ...map.notes.map((n) => [n.id, n] as const),
    ...map.frames.map((f) => [f.id, f] as const),
  ]);
  const changes = map.changes;
  const changeOf = new Map(changes.map((c, i) => [c.item, { ...c, n: i + 1 }]));
  const nextChange = looked !== null && changes[0]?.rev === looked ? changes[1] : changes[0];

  // Measured heights: words wrap as the page draws them, which the core can only estimate.
  useLayoutEffect(() => {
    const element = world.current;
    if (!element) return;
    const read = () => {
      const next = new Map<number, number>();
      for (const el of element.querySelectorAll<HTMLElement>("[data-note]"))
        next.set(Number(el.dataset.note), el.offsetHeight);
      setHeights((was) =>
        was.size === next.size && [...next].every(([k, v]) => was.get(k) === v) ? was : next,
      );
    };
    read();
    const observer = new ResizeObserver(read);
    for (const el of element.querySelectorAll("[data-note]")) observer.observe(el);
    return () => observer.disconnect();
  });

  const noteBox = (n: MapNote): Box => ({
    x: moving.get(n.id)?.x ?? n.x,
    y: moving.get(n.id)?.y ?? n.y,
    w: n.w,
    h: heights.get(n.id) ?? n.h,
  });
  const frameBox = (f: MapFrame): Box => {
    const at = moving.get(f.id);
    const members = notes.filter((n) => n.frame === f.id).map(noteBox);
    const box = around(members);
    const base = box
      ? { x: box.x - PAD, y: box.y - TOP, w: box.w + PAD * 2, h: box.h + TOP + PAD }
      : { x: f.x, y: f.y, w: f.w, h: f.h };
    return at && !box ? { ...base, x: at.x, y: at.y } : base;
  };
  const frameBoxes = frames.map((f) => ({ id: f.id, ...frameBox(f) }));
  const bounds = around([
    ...notes.map(noteBox),
    ...frameBoxes,
    ...map.notes.filter((n) => n.removed && changeOf.has(n.id)).map(noteBox),
  ]);

  // Fitted once the room has a size. A phone opens on the first change, large enough to read.
  useLayoutEffect(() => {
    if (place || size.width <= 0) return;
    const first = changes[0] && byId.get(changes[0].item);
    if (!deck || !first) {
      setPlace(fit(bounds, size));
      return;
    }
    const box = first.kind === "note" ? noteBox(first) : frameBox(first);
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
  // The dots stay at least 12 px apart, however far out the map is.
  const grid = 24 * view.scale * (view.scale < 0.5 ? 2 : 1);

  const primary = selected[0];
  const chosen = primary === undefined ? undefined : byId.get(primary);
  const media = chosen?.kind === "note" && chosen.file && !chosen.removed ? chosen : undefined;

  async function send(edits: MapEdit[], inverse?: (ids: number[]) => MapEdit[]) {
    setMessage(null);
    try {
      const result = await client.editMap({ ...where, rev: map.rev, edits });
      queryClient.setQueryData(keys.map(map.project, map.name), result.map);
      void queryClient.invalidateQueries({ queryKey: keys.maps, exact: true });
      if (inverse) undo.current.push(inverse(result.ids));
      return result;
    } catch (error) {
      const said = describe(error);
      setMessage(`${said.message}${said.hint ? ` ${said.hint}` : ""}`);
      void queryClient.invalidateQueries({ queryKey: keys.map(map.project, map.name) });
      return null;
    } finally {
      setMoving(new Map());
    }
  }

  async function see(through?: number) {
    await client
      .seeMap({ ...where, ...(through === undefined ? {} : { through }) })
      .catch(() => {});
    void queryClient.invalidateQueries({ queryKey: keys.maps });
  }

  function select(ids: number[], into = true) {
    setSelected(ids);
    const item = ids[0] === undefined ? undefined : byId.get(ids[0]);
    if (!into || !item || !place) return;
    const box = item.kind === "note" ? noteBox(item) : frameBox(item);
    setPlace(bringInto(place, box, size));
  }

  /** Select what an edit just added, and bring it into view. */
  function show(done: { ids: number[]; map: MapView } | null) {
    const added = done && done.map.notes.find((n) => n.id === done.ids[0]);
    if (!added || !place) return;
    setSelected(done.ids);
    setPlace(bringInto(place, { x: added.x, y: added.y, w: added.w, h: added.h }, size));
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
    setLooked(target.rev);
    select([target.item]);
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
      setEditor({ kind: "title", id: item.id, text: item.file.name, x: box.x, y: box.y + box.h });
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
    if (!text) return;
    if (next.kind === "words" && next.id === undefined) {
      const placed = next.below === undefined ? { x: next.x, y: next.y } : { below: next.below };
      show(await send([{ op: "add", text, ...placed }], (ids) => [{ op: "remove", id: ids[0]! }]));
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
        (ids) => ids.map((id) => ({ op: "remove", id })),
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
        {
          op: "edit",
          id: media.id,
          file: {
            name: was.name,
            blob: was.blob,
            ...(was.poster ? { poster: was.poster } : {}),
            ...(was.width && was.height ? { width: was.width, height: was.height } : {}),
          },
        },
      ]);
    } catch (error) {
      setMessage(describe(error).message);
    }
  }

  function remove() {
    const item = chosen;
    if (!item || item.removed) return;
    // It stays selected, drawn as a ghost, so u brings it back.
    void send([{ op: "remove", id: item.id }], () => [{ op: "restore", id: item.id }]);
  }

  function restore() {
    const gone =
      chosen?.removed === true
        ? chosen
        : changes.toReversed().find((c) => c.what === "removed" && byId.get(c.item)?.removed);
    const id = gone ? ("item" in gone ? gone.item : gone.id) : undefined;
    if (id === undefined) return;
    void send([{ op: "restore", id }], () => [{ op: "remove", id }]);
    setSelected([id]);
  }

  function link(from: number, to: number) {
    setLinking(null);
    if (from === to) return;
    void send([{ op: "link", from, to }], (ids) => [{ op: "unlink", id: ids[0]! }]);
  }

  function moveTo(frame: number | null) {
    setPicker(null);
    if (chosen?.kind !== "note" || chosen.removed) return;
    const was = chosen;
    void send([{ op: "move", id: was.id, frame }], () => [
      { op: "move", id: was.id, x: was.x, y: was.y, frame: was.frame ?? null },
    ]);
  }

  // Arrow steps gather while keys repeat, then go as one move.
  const nudged = useRef<ReturnType<typeof setTimeout> | null>(null);
  function nudge(dx: number, dy: number) {
    const item = chosen;
    if (!item || item.removed) {
      setPlace({ ...view, x: view.x - dx * 2, y: view.y - dy * 2 });
      return;
    }
    const box = item.kind === "note" ? noteBox(item) : frameBox(item);
    const next = new Map(moving);
    next.set(item.id, { x: box.x + dx, y: box.y + dy });
    setMoving(next);
    if (nudged.current) clearTimeout(nudged.current);
    nudged.current = setTimeout(() => {
      const at = next.get(item.id)!;
      const from =
        item.kind === "note"
          ? { x: item.x, y: item.y }
          : { x: frameBox(item).x - dx, y: frameBox(item).y - dy };
      void send([{ op: "move", id: item.id, x: Math.round(at.x), y: Math.round(at.y) }], () => [
        { op: "move", id: item.id, ...from },
      ]);
    }, 350);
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
        if (linking !== null && primary !== undefined) link(linking, primary);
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
      case "toFrame":
        if (chosen?.kind !== "note") return false;
        setPicker("frame");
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
      case "undo": {
        const last = undo.current.pop();
        if (last) void send(last);
        else setMessage("Nothing of yours to undo here.");
        return true;
      }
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
        else setSelected([]);
        return true;
      case "nudge":
        nudge(action.dx, action.dy);
        return true;
      case "zoom":
        setPlace(
          zoomAt(view, stepScale(view.scale, action.by), { x: size.width / 2, y: size.height / 2 }),
        );
        return true;
      case "fit":
        setPlace(fit(bounds, size));
        return true;
      case "openMap":
        setPicker("map");
        return true;
      case "download":
        if (!media) return false;
        window.location.assign(client.mapFileUrl(map.id, media.id));
        return true;
      case "replace":
        if (!media) return false;
        file.current?.click();
        return true;
      case "menu":
      case "keys":
        return false;
    }
  }

  // The selected picture or clip, as a one-file ask, so it plays and opens as a take does.
  const ask = useMemo(() => (media ? mediaAsk(map, media) : null), [map, media]);

  useKeys((event, inText) => {
    if (editor || picker || stage?.full != null) return;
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

  // The wheel pans; with Ctrl, or a pinch on a touchpad, it zooms where the pointer is.
  useEffect(() => {
    const element = room.current;
    if (!element || !place) return;
    const wheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      if (event.ctrlKey || event.metaKey) {
        const scale = view.scale * Math.exp(-event.deltaY * 0.01);
        setPlace(
          zoomAt(view, scale, { x: event.clientX - rect.left, y: event.clientY - rect.top }),
        );
      } else setPlace({ ...view, x: view.x - event.deltaX, y: view.y - event.deltaY });
    };
    element.addEventListener("wheel", wheel, { passive: false });
    return () => element.removeEventListener("wheel", wheel);
  });

  const toMap = (clientX: number, clientY: number) => {
    const rect = room.current!.getBoundingClientRect();
    return {
      x: (clientX - rect.left - view.x) / view.scale,
      y: (clientY - rect.top - view.y) / view.scale,
    };
  };

  function down(event: React.PointerEvent) {
    if ((event.target as HTMLElement).closest("textarea, input, button, video")) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    room.current?.setPointerCapture(event.pointerId);
    if (pointers.current.size === 2) {
      const [a, b] = [...pointers.current.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      setMoving(new Map());
      gesture.current = {
        kind: "pinch",
        d: Math.hypot(a.x - b.x, a.y - b.y),
        cx: (a.x + b.x) / 2,
        cy: (a.y + b.y) / 2,
        from: view,
      };
      return;
    }
    const target = event.target as HTMLElement;
    const noteEl = target.closest<HTMLElement>("[data-note]");
    const frameEl = target.closest<HTMLElement>("[data-frame-title]");
    const id = Number(noteEl?.dataset.note ?? frameEl?.dataset.frameTitle ?? NaN);
    if (!Number.isNaN(id)) {
      const item = byId.get(id)!;
      if (linking !== null && item.kind === "note") {
        link(linking, id);
        return;
      }
      if (event.shiftKey) {
        setSelected(selected.includes(id) ? selected.filter((s) => s !== id) : [...selected, id]);
        return;
      }
      if (!selected.includes(id)) setSelected([id]);
      if (item.removed) return;
      const box = item.kind === "note" ? noteBox(item) : frameBox(item);
      gesture.current = {
        kind: "item",
        id,
        frame: item.kind === "frame",
        sx: event.clientX,
        sy: event.clientY,
        ox: box.x,
        oy: box.y,
        moved: false,
      };
      return;
    }
    gesture.current = {
      kind: "pan",
      sx: event.clientX,
      sy: event.clientY,
      from: view,
      moved: false,
    };
  }

  function drag(event: React.PointerEvent) {
    if (!pointers.current.has(event.pointerId)) return;
    pointers.current.set(event.pointerId, { x: event.clientX, y: event.clientY });
    const g = gesture.current;
    if (!g) return;
    if (g.kind === "pinch") {
      const [a, b] = [...pointers.current.values()] as [
        { x: number; y: number },
        { x: number; y: number },
      ];
      if (!a || !b) return;
      const rect = room.current!.getBoundingClientRect();
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      const zoomed = zoomAt(g.from, g.from.scale * (Math.hypot(a.x - b.x, a.y - b.y) / g.d), {
        x: g.cx - rect.left,
        y: g.cy - rect.top,
      });
      setPlace({ ...zoomed, x: zoomed.x + cx - g.cx, y: zoomed.y + cy - g.cy });
      return;
    }
    const dx = event.clientX - g.sx;
    const dy = event.clientY - g.sy;
    if (!g.moved && Math.hypot(dx, dy) < 4) return;
    g.moved = true;
    if (g.kind === "pan") setPlace({ ...g.from, x: g.from.x + dx, y: g.from.y + dy });
    else setMoving(new Map([[g.id, { x: g.ox + dx / view.scale, y: g.oy + dy / view.scale }]]));
  }

  function up(event: React.PointerEvent) {
    pointers.current.delete(event.pointerId);
    const g = gesture.current;
    if (pointers.current.size > 0) {
      if (g?.kind === "pinch") gesture.current = null;
      return;
    }
    gesture.current = null;
    if (!g || g.kind === "pinch") return;
    if (g.kind === "pan") {
      if (!g.moved) {
        setSelected([]);
        setLinking(null);
      }
      return;
    }
    if (!g.moved) return;
    const at = moving.get(g.id);
    const item = byId.get(g.id)!;
    if (!at) return;
    const x = Math.round(at.x);
    const y = Math.round(at.y);
    if (item.kind === "frame") {
      void send([{ op: "move", id: item.id, x, y }], () => [
        { op: "move", id: item.id, x: g.ox, y: g.oy },
      ]);
      return;
    }
    const note = item as MapNote;
    const box = noteBox(note);
    const inside = frameAt(frameBoxes, { x: x + box.w / 2, y: y + box.h / 2 });
    const stays =
      note.frame !== undefined &&
      frameBoxes.some((f) => f.id === note.frame && inside?.id === f.id);
    const frame = stays ? note.frame! : (inside?.id ?? null);
    void send([{ op: "move", id: note.id, x, y, frame }], () => [
      { op: "move", id: note.id, x: note.x, y: note.y, frame: note.frame ?? null },
    ]);
  }

  const stage = useMaybeStage(ask);

  const canvas = (
    <div
      ref={room}
      role="application"
      aria-label={`Map ${map.project}/${map.name}`}
      className="relative min-h-0 flex-1 touch-none overflow-hidden bg-stage select-none"
      style={{
        backgroundImage:
          "radial-gradient(circle, color-mix(in oklab, var(--foreground) 9%, transparent) 1px, transparent 1.2px)",
        backgroundSize: `${grid}px ${grid}px`,
        backgroundPosition: `${view.x}px ${view.y}px`,
      }}
      onPointerDown={down}
      onPointerMove={drag}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={(event) => {
        const target = event.target as HTMLElement;
        const id = Number(
          target.closest<HTMLElement>("[data-note]")?.dataset.note ??
            target.closest<HTMLElement>("[data-frame-title]")?.dataset.frameTitle ??
            NaN,
        );
        if (!Number.isNaN(id)) {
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
      <div
        ref={world}
        className="absolute top-0 left-0 origin-top-left"
        style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})` }}
      >
        {frames.map((f) => {
          const box = frameBox(f);
          const count = notes.filter((n) => n.frame === f.id).length;
          return (
            <div
              key={f.id}
              className={cn(
                "absolute rounded-(--radius) border bg-background",
                selected.includes(f.id)
                  ? "border-key"
                  : changeOf.has(f.id)
                    ? "border-foreground"
                    : "border-line",
              )}
              style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
            >
              <div
                data-frame-title={f.id}
                className="absolute top-0 left-0 flex h-8 cursor-grab items-baseline gap-2 pt-[9px] pl-3 text-[13px] font-medium whitespace-nowrap"
              >
                {f.title}
                <span className="font-mono text-[11px] font-normal text-dim">{count}</span>
              </div>
            </div>
          );
        })}
        <svg
          className="pointer-events-none absolute top-0 left-0 overflow-visible"
          width="1"
          height="1"
        >
          {map.links
            .filter((l) => !l.removed)
            .map((l) => {
              const a = byId.get(l.from);
              const b = byId.get(l.to);
              if (a?.kind !== "note" || b?.kind !== "note" || a.removed || b.removed) return null;
              const line = between(noteBox(a), noteBox(b));
              const on = selected.includes(l.from) || selected.includes(l.to);
              return (
                <line
                  key={l.id}
                  {...line}
                  strokeWidth={on ? 1.25 : 1}
                  className={
                    on ? "stroke-key" : changeOf.has(l.id) ? "stroke-foreground" : "stroke-dim/55"
                  }
                />
              );
            })}
          {changes.map((c) => {
            const note = byId.get(c.item);
            if (c.what !== "moved" || !c.from || note?.kind !== "note" || note.removed) return null;
            const ghost = { x: c.from.x, y: c.from.y, w: note.w, h: 62 };
            const line = between(ghost, noteBox(note));
            const angle = Math.atan2(line.y2 - line.y1, line.x2 - line.x1);
            const head = (turn: number) =>
              `${line.x2 - 6 * Math.cos(angle + turn)},${line.y2 - 6 * Math.sin(angle + turn)}`;
            return (
              <g key={`was-${c.item}`} className="stroke-foreground" fill="none">
                <line {...line} strokeDasharray="3 3" />
                <path d={`M${head(-0.5)} L${line.x2},${line.y2} L${head(0.5)}`} />
              </g>
            );
          })}
        </svg>
        {changes.map((c) => {
          const note = byId.get(c.item);
          if (c.what !== "moved" || !c.from || note?.kind !== "note" || note.removed) return null;
          return (
            <div
              key={`was-${c.item}`}
              className="absolute flex items-center justify-center rounded-(--radius) border border-dashed border-[#5a5a5a] font-mono text-[11px] text-dim"
              style={{ left: c.from.x, top: c.from.y, width: note.w, height: 62 }}
            >
              #{note.id} was here
            </div>
          );
        })}
        {map.notes
          .filter((n) => !n.removed || changeOf.has(n.id) || selected.includes(n.id))
          .map((n) => (
            <NoteCard
              key={n.id}
              note={n}
              box={noteBox(n)}
              selected={selected.includes(n.id)}
              changed={changeOf.has(n.id)}
              stage={media?.id === n.id ? stage : null}
              keys={!deck}
              url={client.mapFileUrl(map.id, n.id)}
            />
          ))}
        {[...changeOf.values()].map((c) => {
          const item = byId.get(c.item);
          if (!item) return null;
          const box = item.kind === "note" ? noteBox(item) : frameBox(item);
          return (
            <div
              key={`mark-${c.item}`}
              className="pointer-events-none absolute flex h-[18px] items-center gap-1.5 font-mono text-[11px] whitespace-nowrap"
              style={{ left: box.x, top: box.y - 23 }}
            >
              <Num n={c.n} out={c.what === "removed"} />
              {c.what}
              {!deck && nextChange?.item === c.item && (
                <Key next className="h-[18px] min-w-[18px] text-[11px]">
                  {MAP_KEYS.nextChange}
                </Key>
              )}
            </div>
          );
        })}
        {editor && (
          <EditorBox editor={editor} onKeep={(e) => void keep(e)} onDrop={() => setEditor(null)} />
        )}
      </div>
      {deck && (
        <EdgeMarks
          changes={changes}
          byId={byId}
          box={(item) => (item.kind === "note" ? noteBox(item) : frameBox(item))}
          view={view}
          size={size}
        />
      )}
      {(message || linking !== null) && (
        <p
          role="status"
          className="absolute bottom-3 left-3 max-w-[min(640px,calc(100%-24px))] rounded-md border border-line bg-raised px-3 py-2 text-[13px] leading-snug"
        >
          {linking !== null
            ? deck
              ? `Tap the note to link #${linking} to.`
              : `Link #${linking} to: click a note, or Tab to it and press ↵. Esc stops.`
            : message}
        </p>
      )}
      {picker && (
        <Picker
          title={picker === "frame" ? `Move #${primary} to` : "Open a map"}
          options={
            picker === "frame"
              ? [
                  ...frames.map((f) => ({ label: f.title, act: () => moveTo(f.id) })),
                  ...(chosen?.kind === "note" && chosen.frame !== undefined
                    ? [{ label: "Out of its frame", act: () => moveTo(null) }]
                    : []),
                ]
              : maps.map((m) => ({
                  label: `${m.project}/${m.name}`,
                  meta: m.unseen ? `${m.unseen} new` : undefined,
                  act: () => {
                    setPicker(null);
                    navigate(mapHref(m.project, m.name));
                  },
                }))
          }
          onClose={() => setPicker(null)}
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
    </div>
  );

  const counts = `${notes.length} notes · ${frames.length} frames · ${map.links.filter((l) => !l.removed).length} links`;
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
          if (!next) return;
          setLooked(next.rev);
          select([next.item]);
        }}
        onNote={startAdd}
        onLink={() => act({ type: "link" })}
        onOpen={() => act({ type: "open" })}
        onPick={() => setPicker("map")}
        full={full}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1">
      <section aria-label="The map" className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line bg-background pr-3 pl-4 whitespace-nowrap">
          <button
            type="button"
            onClick={() => setPicker("map")}
            className="-ml-2 flex h-[30px] items-center gap-1 rounded-sm px-2 hover:bg-raised"
          >
            <span className="font-mono text-sm">{map.project}</span>
            <ChevronDown className="size-3.5 text-dim" />
          </button>
          <span className="text-lg font-light text-line">/</span>
          <button
            type="button"
            onClick={() => setPicker("map")}
            className="-ml-2 flex h-[30px] items-center gap-1 rounded-sm px-2 hover:bg-raised"
          >
            <span className="text-[15px] font-medium">{map.name}</span>
            <ChevronDown className="size-3.5 text-dim" />
          </button>
          <Key>{MAP_KEYS.openMap}</Key>
          <span className="text-xs text-dim">Open a map</span>
          <div className="ml-auto flex items-center gap-[18px] text-xs text-dim">
            <span className="font-mono">{counts}</span>
            <span className="flex items-center gap-1.5">
              <Key>{MAP_KEYS.zoomOut}</Key>
              <span className="font-mono text-foreground">{Math.round(view.scale * 100)}%</span>
              <Key>{MAP_KEYS.zoomIn}</Key>
            </span>
          </div>
        </div>
        {canvas}
        <div className="flex h-9 shrink-0 items-center gap-5 border-t border-line bg-background px-4 text-xs whitespace-nowrap text-dim">
          <Pair keys={[MAP_KEYS.add]} onClick={startAdd}>
            Add a note
          </Pair>
          <Pair keys={[...MAP_KEYS.frameAround]} onClick={() => act({ type: "frameAround" })}>
            Frame around the selected
          </Pair>
          <Pair keys={[...MAP_KEYS.paste]}>Paste a picture or clip</Pair>
          <span>Drag the empty map to pan</span>
          <Pair keys={[MAP_KEYS.fit]} onClick={() => act({ type: "fit" })}>
            Fit the map
          </Pair>
          <span className="ml-auto">
            <KeysFoot context={{ mode: "review", choices: 0, files: 0 }} groups={mapSheet()} />
          </span>
        </div>
      </section>
      <Column
        map={map}
        chosen={chosen}
        next={nextChange}
        selectChange={(c) => {
          setLooked(c.rev);
          select([c.item]);
        }}
        act={act}
        stage={stage}
      />
      {full}
    </div>
  );
}

/** A stage for the selected picture or clip, new for each, so it starts fresh. */
function useMaybeStage(ask: Ask | null): StageState | null {
  const empty = useMemo(() => mediaAskPlaceholder, []);
  const stage = useStage(ask ?? empty);
  return ask ? stage : null;
}

const mediaAskPlaceholder = {
  id: 0,
  kind: "ask",
  project: "",
  lane: "",
  question: "",
  choices: [],
  files: [],
  state: "answered",
  price: 0,
  createdAt: "",
  queuedAt: "",
} as unknown as Ask;

function mediaAsk(map: MapView, note: MapNote): Ask {
  const f = note.file!;
  const ask = {
    ...mediaAskPlaceholder,
    // An ask's id that no ask has, so the stage starts fresh for each note.
    id: -(map.id * 1_000_000 + note.id),
    project: map.project,
    question: f.name,
    files: [
      {
        index: 0,
        name: f.name,
        blob: f.blob,
        size: f.size,
        mime: f.mime,
        kind: f.kind,
        price: 0,
        ...(f.duration ? { duration: f.duration } : {}),
        ...(f.poster ? { poster: f.poster } : {}),
      },
    ],
  } as Ask;
  return servedFrom(ask, () => client.mapFileUrl(map.id, note.id));
}

async function upload(file: File) {
  const sha = await sha256Hex(new Uint8Array(await file.arrayBuffer()));
  if (!(await client.hasBlob(sha))) await client.putBlob(sha, file);
  const shape = await measure(file);
  let poster: string | undefined;
  if (shape.still) {
    poster = await sha256Hex(new Uint8Array(await shape.still.arrayBuffer()));
    if (!(await client.hasBlob(poster))) await client.putBlob(poster, shape.still);
  }
  return {
    name: file.name || (file.type.startsWith("video/") ? "clip" : "picture"),
    blob: sha,
    ...(poster ? { poster } : {}),
    ...(shape.width && shape.height ? { width: shape.width, height: shape.height } : {}),
  };
}

/** A picture's or clip's size, and a clip's still for its poster. */
async function measure(file: File): Promise<{ width?: number; height?: number; still?: Blob }> {
  const url = URL.createObjectURL(file);
  try {
    if (file.type.startsWith("image/")) {
      const img = new Image();
      img.src = url;
      await img.decode();
      return { width: img.naturalWidth, height: img.naturalHeight };
    }
    const video = document.createElement("video");
    video.muted = true;
    video.preload = "auto";
    video.src = url;
    const once = (event: string) =>
      new Promise((done, fail) => {
        video.addEventListener(event, done, { once: true });
        video.addEventListener("error", fail, { once: true });
      });
    await once("loadeddata");
    video.currentTime = Math.min(0.1, video.duration || 0);
    await once("seeked");
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d")?.drawImage(video, 0, 0);
    const still = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.85));
    return { width: video.videoWidth, height: video.videoHeight, ...(still ? { still } : {}) };
  } catch {
    return {};
  } finally {
    URL.revokeObjectURL(url);
  }
}

function Num({ n, out }: { n: number; out?: boolean }) {
  return (
    <span
      className={cn(
        "inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[3px] px-1 font-mono text-[11px] font-semibold",
        out ? "border border-foreground text-foreground" : "bg-foreground text-background",
      )}
    >
      {n}
    </span>
  );
}

function Pair({
  keys: caps,
  onClick,
  next,
  children,
}: {
  keys: string[];
  onClick?: () => void;
  next?: boolean;
  children: React.ReactNode;
}) {
  const body = (
    <>
      {caps.map((k) => (
        <Key key={k} next={next}>
          {k}
        </Key>
      ))}
      {children}
    </>
  );
  return onClick ? (
    <button
      type="button"
      onClick={onClick}
      className="flex items-center gap-1.5 hover:text-foreground"
    >
      {body}
    </button>
  ) : (
    <span className="flex items-center gap-1.5">{body}</span>
  );
}

function NoteCard({
  note,
  box,
  selected,
  changed,
  stage,
  keys: caps,
  url,
}: {
  note: MapNote;
  box: Box;
  selected: boolean;
  changed: boolean;
  stage: StageState | null;
  keys: boolean;
  url: string;
}) {
  const foot = (
    <div className="mt-[7px] flex justify-between gap-2 font-mono text-[11px] whitespace-nowrap text-dim">
      <span className={cn(note.added.by === "person" && "font-sans text-[11.5px]")}>
        {note.removed ? `removed · ${byWord(note.changed.by)}` : byWord(note.added.by)}
      </span>
      <span>#{note.id}</span>
    </div>
  );
  const frame = cn(
    "absolute rounded-(--radius) border text-[13px] leading-[1.42]",
    note.removed
      ? "border-dashed border-[#5a5a5a] bg-transparent"
      : selected
        ? note.file
          ? "border-key bg-surface outline outline-1 outline-key"
          : "border-key bg-surface shadow-[inset_0_0_0_1px_var(--accent)]"
        : changed
          ? "border-foreground bg-surface"
          : "border-line bg-surface",
  );
  const style = { left: box.x, top: box.y, width: note.w };
  if (!note.file) {
    return (
      <div
        data-note={note.id}
        className={cn(frame, "cursor-grab px-[11px] pt-[9px] pb-2")}
        style={style}
      >
        <Note
          text={note.text ?? ""}
          className={cn(
            "gap-[5px] text-foreground [&_li]:marker:text-dim",
            note.removed && "text-dim line-through decoration-[#6a6a6a]",
          )}
        />
        {foot}
      </div>
    );
  }
  const f = note.file;
  const ratio = f.width && f.height ? Math.min(1.5, Math.max(0.3, f.height / f.width)) : 0.5625;
  const shot = Math.round(note.w * ratio);
  return (
    <div data-note={note.id} className={cn(frame, "cursor-grab overflow-hidden p-0")} style={style}>
      <div
        className="relative overflow-hidden border-b border-line bg-stage"
        style={{ height: shot }}
      >
        {stage && f.kind === "clip" ? (
          <FileView ask={stage.ask} index={0} transport={stage.transport} focused visible />
        ) : f.kind === "picture" ? (
          <img src={url} alt={f.name} draggable={false} className="size-full object-cover" />
        ) : f.poster ? (
          <img
            src={`${url}/poster`}
            alt={f.name}
            draggable={false}
            className="size-full object-cover"
          />
        ) : null}
      </div>
      {f.kind === "clip" && <PlayRow file={f} stage={stage} caps={caps} />}
      <div className="flex justify-between gap-2 px-[11px] pt-[7px] text-[11.5px] whitespace-nowrap">
        <span className="truncate">{f.name}</span>
      </div>
      <div className="flex justify-between gap-2 px-[11px] pb-[7px] font-mono text-[11px] whitespace-nowrap text-dim">
        <span>{note.removed ? `removed · ${byWord(note.changed.by)}` : byWord(note.added.by)}</span>
        <span>#{note.id}</span>
      </div>
    </div>
  );
}

function PlayRow({
  file,
  stage,
  caps,
}: {
  file: NonNullable<MapNote["file"]>;
  stage: StageState | null;
  caps: boolean;
}) {
  return stage ? (
    <LivePlayRow stage={stage} caps={caps} />
  ) : (
    <PlayLine time={0} length={file.duration ?? 0} playing={false} />
  );
}

function LivePlayRow({ stage, caps }: { stage: StageState; caps: boolean }) {
  useTransportState(stage.transport);
  const t = stage.transport;
  return (
    <PlayLine
      time={t.time}
      length={t.duration || stage.ask.files[0]?.duration || 0}
      playing={t.playing}
      caps={caps}
      onToggle={() => t.toggle()}
    />
  );
}

function PlayLine({
  time,
  length,
  playing,
  caps,
  onToggle,
}: {
  time: number;
  length: number;
  playing: boolean;
  caps?: boolean;
  onToggle?: () => void;
}) {
  return (
    <div className="flex h-[26px] items-center gap-[7px] border-b border-line px-[11px] text-[11px] text-dim">
      {caps && <Key className="h-[18px] text-[11px]">{MAP_KEYS.play}</Key>}
      <button
        type="button"
        aria-label={playing ? "Pause" : "Play"}
        onClick={onToggle}
        className="text-foreground"
      >
        {playing ? (
          <span className="block h-2.5 w-2.5 border-x-[3px] border-foreground" />
        ) : (
          <Play className="size-[13px] fill-current stroke-none" />
        )}
      </button>
      <span className="font-mono">
        <span className="text-foreground">{clock(time)}</span> / {clock(length)}
      </span>
      <span className="relative h-0.5 flex-1 rounded-[1px] bg-line">
        <span
          className="absolute inset-y-0 left-0 rounded-[1px] bg-foreground"
          style={{ width: `${length ? Math.min(100, (time / length) * 100) : 0}%` }}
        />
      </span>
    </div>
  );
}

function EditorBox({
  editor,
  onKeep,
  onDrop,
}: {
  editor: Editor;
  onKeep: (e: Editor) => void;
  onDrop: () => void;
}) {
  const [text, setText] = useState(editor.text);
  const done = useRef(false);
  const finish = (keep: boolean) => {
    if (done.current) return;
    done.current = true;
    if (keep) onKeep({ ...editor, text });
    else onDrop();
  };
  const onKey = (event: React.KeyboardEvent) => {
    event.stopPropagation();
    if (event.key === "Escape") finish(false);
    else if (event.key === "Enter" && (event.ctrlKey || event.metaKey || editor.kind === "title")) {
      event.preventDefault();
      finish(true);
    }
  };
  const common = {
    autoFocus: true,
    value: text,
    "data-own-keys": "",
    onKeyDown: onKey,
    onBlur: () => finish(true),
    onPointerDown: (event: React.PointerEvent) => event.stopPropagation(),
  };
  if (editor.kind === "title") {
    return (
      <input
        {...common}
        aria-label={editor.id === undefined ? "The new frame's title" : "The new name"}
        placeholder={editor.id === undefined ? "Frame title" : undefined}
        onChange={(event) => setText(event.currentTarget.value)}
        className="absolute h-8 w-[240px] rounded-(--radius) border border-key bg-raised px-2 text-[13px] font-medium outline-none"
        style={{ left: editor.x, top: editor.y }}
      />
    );
  }
  return (
    <textarea
      {...common}
      aria-label={editor.id === undefined ? "The new note's words" : "The note's words"}
      placeholder="Words, in Markdown. Ctrl ↵ keeps them, Esc drops them."
      onChange={(event) => {
        setText(event.currentTarget.value);
        event.currentTarget.style.height = "auto";
        event.currentTarget.style.height = `${event.currentTarget.scrollHeight + 2}px`;
      }}
      onFocus={(event) => {
        event.currentTarget.style.height = `${Math.max(80, event.currentTarget.scrollHeight + 2)}px`;
        event.currentTarget.setSelectionRange(text.length, text.length);
      }}
      className="absolute z-10 resize-none rounded-(--radius) border border-key bg-surface px-[11px] pt-[9px] pb-2 text-[13px] leading-[1.42] outline-none"
      style={{ left: editor.x, top: editor.y, width: editor.w }}
    />
  );
}

function Picker({
  title,
  options,
  onClose,
}: {
  title: string;
  options: { label: string; meta?: string; act: () => void }[];
  onClose: () => void;
}) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  return (
    <div
      ref={box}
      tabIndex={-1}
      role="dialog"
      aria-label={title}
      data-own-keys=""
      onPointerDown={(event) => event.stopPropagation()}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) onClose();
      }}
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onClose();
        }
        const index = Number(event.key) - 1;
        if (index >= 0 && index < Math.min(options.length, 9)) {
          event.preventDefault();
          options[index]!.act();
        }
      }}
      className="absolute top-3 left-1/2 z-20 w-[min(360px,calc(100%-24px))] -translate-x-1/2 rounded-md border border-line bg-raised p-1.5 text-[14px] shadow-[0_8px_24px_rgba(0,0,0,0.45)] outline-none"
    >
      <p className="px-2.5 pt-1 pb-2 text-xs text-dim">{title}</p>
      {options.length === 0 && <p className="px-2.5 pb-2 text-dim">Nothing to choose.</p>}
      {options.map((o, i) => (
        <button
          key={o.label}
          type="button"
          onClick={o.act}
          className="flex min-h-10 w-full items-center gap-2.5 rounded-sm px-2.5 text-left hover:bg-line pointer-coarse:min-h-[52px]"
        >
          {i < 9 && <Key>{i + 1}</Key>}
          <span className="min-w-0 flex-1 truncate">{o.label}</span>
          {o.meta && <span className="font-mono text-xs text-dim">{o.meta}</span>}
        </button>
      ))}
    </div>
  );
}

/** On the phone, a mark at the screen's edge for each change out of view, level with it. */
function EdgeMarks({
  changes,
  byId,
  box,
  view,
  size,
}: {
  changes: MapChange[];
  byId: Map<number, MapNote | MapFrame>;
  box: (item: MapNote | MapFrame) => Box;
  view: Place;
  size: { width: number; height: number };
}) {
  const out = changes.flatMap((c, i) => {
    const item = byId.get(c.item);
    if (!item) return [];
    const b = box(item);
    const left = view.x + b.x * view.scale;
    const right = left + b.w * view.scale;
    if (right > 0 && left < size.width) return [];
    const wish = view.y + (b.y + b.h / 2) * view.scale - 10;
    return [{ c, n: i + 1, side: left < 0 ? ("left" as const) : ("right" as const), wish }];
  });
  // Marks on one side keep apart, so two changes in nearly the same direction read as two.
  const tops = new Map<MapChange, number>();
  for (const side of ["left", "right"]) {
    const marks = out.filter((m) => m.side === side);
    const spaced = spread(
      marks.map((m) => m.wish),
      22,
      4,
      size.height - 24,
    );
    marks.forEach((m, k) => tops.set(m.c, spaced[k]!));
  }
  return out.map(({ c, n, side }) => (
    <div
      key={c.item}
      className={cn(
        "pointer-events-none absolute flex h-5 items-center gap-px font-mono",
        side === "right" ? "right-1" : "left-1",
      )}
      style={{ top: tops.get(c) }}
    >
      {side === "left" && <ChevronLeft className="size-3.5" />}
      <Num n={n} out={c.what === "removed"} />
      {side === "right" && <ChevronRight className="size-3.5" />}
    </div>
  ));
}

function changeWords(c: MapChange, item: MapNote | MapFrame | undefined) {
  return (
    <>
      <span className="mr-1.5 font-mono text-[11px] text-foreground">{c.what}</span>
      <span className={cn(c.what === "removed" && "text-dim line-through decoration-[#6a6a6a]")}>
        {itemName(item)}
      </span>
    </>
  );
}

function Column({
  map,
  chosen,
  next,
  selectChange,
  act,
  stage,
}: {
  map: MapView;
  chosen: MapNote | MapFrame | undefined;
  next: MapChange | undefined;
  selectChange: (c: MapChange) => void;
  act: (action: MapAction) => boolean;
  stage: StageState | null;
}) {
  const width = useColumnWidth();
  const byId = new Map<number, MapNote | MapFrame>([
    ...map.notes.map((n) => [n.id, n] as const),
    ...map.frames.map((f) => [f.id, f] as const),
  ]);
  const who = [...new Set(map.changes.map((c) => c.by))].toSorted();
  const seenAt = map.seenAt ? new Date(map.seenAt) : null;
  return (
    <aside
      aria-label="Since you looked"
      className="flex shrink-0 flex-col overflow-y-auto border-l border-line bg-surface"
      style={{ width }}
    >
      <div className="flex h-12 shrink-0 items-center pr-4 pl-5">
        <h2 className="text-[15px] font-medium">Since you looked</h2>
        {seenAt && (
          <span className="ml-auto text-xs text-dim">
            since{" "}
            <span className="font-mono">
              {seenAt.toLocaleTimeString([], {
                hour: "2-digit",
                minute: "2-digit",
                hourCycle: "h23",
              })}
            </span>
            , {relative(map.seenAt!)}
          </span>
        )}
      </div>
      <p className="px-5 text-[13px] leading-[1.45] text-dim">
        {map.changes.length === 0 ? (
          "Nothing changed since you looked. What agents change shows here, marked on the map."
        ) : (
          <>
            <b className="font-medium text-foreground">
              {map.changes.length} {map.changes.length === 1 ? "change" : "changes"}
            </b>{" "}
            by{" "}
            {who.map((w, i) => (
              <span key={w}>
                {i === 0 ? "" : i === who.length - 1 ? " and " : ", "}
                <span className="font-mono text-foreground">{w}</span>
              </span>
            ))}
            . Each stays marked on the map until you have looked at it.
          </>
        )}
      </p>
      {map.changes.length > 0 && (
        <>
          <div className="mx-3 mt-3 flex flex-col gap-0.5">
            {map.changes.map((c, i) => {
              const item = byId.get(c.item);
              const file = item?.kind === "note" ? item.file : undefined;
              return (
                <button
                  key={c.item}
                  type="button"
                  onClick={() => selectChange(c)}
                  className={cn(
                    "grid grid-cols-[22px_1fr_auto] gap-x-2.5 rounded-(--radius) px-2 py-[9px] text-left",
                    next?.item === c.item && "bg-raised",
                  )}
                >
                  <span className="mt-px">
                    <Num n={i + 1} out={c.what === "removed"} />
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[13.5px] leading-[1.38]">
                      {changeWords(c, item)}
                    </span>
                    <span className="mt-[3px] flex items-center gap-1 truncate text-[11.5px] text-dim">
                      {changeMeta(c, map).join(" · ")}
                      {c.what === "removed" && (
                        <>
                          {" · "}
                          <Key>{MAP_KEYS.restore}</Key> Bring back
                        </>
                      )}
                    </span>
                  </span>
                  {file && item && (
                    <img
                      alt=""
                      src={
                        file.kind === "picture"
                          ? client.mapFileUrl(map.id, item.id)
                          : file.poster
                            ? client.mapFileUrl(map.id, item.id, true)
                            : undefined
                      }
                      className="h-9 w-16 self-center rounded-[2px] border border-line bg-stage object-cover"
                    />
                  )}
                </button>
              );
            })}
          </div>
          <div className="flex gap-[18px] px-5 pt-2.5 text-xs text-dim">
            <Pair keys={[MAP_KEYS.nextChange]} next onClick={() => act({ type: "nextChange" })}>
              <span>Next change</span>
            </Pair>
            <Pair keys={[...MAP_KEYS.seenAll]} onClick={() => act({ type: "seenAll" })}>
              Mark all as seen
            </Pair>
          </div>
        </>
      )}
      <hr className="mt-4 border-line" />
      {chosen ? (
        <Selected map={map} item={chosen} act={act} stage={stage} />
      ) : (
        <p className="px-5 pt-3.5 text-[13px] text-dim">
          Select a note to see it here: click it, or press Tab.
        </p>
      )}
      <div className="mt-auto flex h-9 shrink-0 items-center justify-center gap-1.5 text-xs text-dim pointer-coarse:hidden">
        <Key>{MAP_KEYS.tab}</Key>next note
        <span className="w-3.5" />
        <Key>{MAP_KEYS.selectNone}</Key>select none
      </div>
    </aside>
  );
}

function Selected({
  map,
  item,
  act,
  stage,
}: {
  map: MapView;
  item: MapNote | MapFrame;
  act: (a: MapAction) => boolean;
  stage: StageState | null;
}) {
  const frameTitle =
    item.kind === "note" && item.frame !== undefined
      ? map.frames.find((f) => f.id === item.frame)?.title
      : undefined;
  const linked = item.kind === "note" ? linkedTo(item.id, map) : [];
  const file = item.kind === "note" ? item.file : undefined;
  const row = (k: string[], label: string, action: MapAction) => (
    <button
      key={label}
      type="button"
      onClick={() => act(action)}
      className="flex min-h-10 items-center gap-2.5 rounded-[calc(var(--radius)*1.4)] border border-line bg-raised px-2.5 text-[14px] whitespace-nowrap hover:border-dim"
    >
      {k.map((each) => (
        <Key key={each} className="h-[22px] min-w-[22px]">
          {each}
        </Key>
      ))}
      {label}
    </button>
  );
  const rows = item.removed
    ? [row([MAP_KEYS.restore], "Bring back", { type: "restore" })]
    : item.kind === "frame"
      ? [
          row([MAP_KEYS.edit], "Rename", { type: "edit" }),
          row([MAP_KEYS.remove], "Remove", { type: "remove" }),
        ]
      : [
          ...(file?.kind === "clip"
            ? [
                row([MAP_KEYS.play], stage?.transport.playing ? "Pause" : "Play here", {
                  type: "play",
                }),
              ]
            : []),
          ...(file
            ? [
                row([MAP_KEYS.open], "Open full size", { type: "open" }),
                row([MAP_KEYS.replace], "Replace the file", { type: "replace" }),
              ]
            : []),
          row([MAP_KEYS.edit], file ? "Rename" : "Change the words", { type: "edit" }),
          row([MAP_KEYS.link], "Link to a note", { type: "link" }),
          row([MAP_KEYS.toFrame], "Move to a frame", { type: "toFrame" }),
          ...(file ? [row([MAP_KEYS.download], "Download", { type: "download" })] : []),
          row([MAP_KEYS.remove], "Remove", { type: "remove" }),
        ];
  return (
    <>
      <div className="px-5 pt-3.5">
        <div className="flex items-center gap-2.5 text-xs whitespace-nowrap text-dim">
          <span className="font-mono text-key">#{item.id}</span>
          <span className="font-mono">{byWord(item.changed.by)}</span>
          <span>{relative(item.changed.at)}</span>
          {frameTitle && <span className="truncate">in {frameTitle}</span>}
        </div>
        {item.kind === "note" && !file ? (
          <Note
            text={item.text ?? ""}
            className="mt-1.5 text-[15px] leading-[1.42] text-foreground"
          />
        ) : (
          <h1 className="mt-1.5 text-[19px] leading-[1.32] font-medium break-words">
            {itemName(item)}
          </h1>
        )}
        {file && (
          <p className="mt-1 font-mono text-[11.5px] text-dim">
            {[
              file.kind,
              file.duration ? clock(file.duration) : undefined,
              file.width && file.height ? `${file.width}×${file.height}` : undefined,
              bytes(file.size),
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        )}
        {linked.length > 0 && (
          <div className="mt-3 flex flex-col gap-[5px] text-[12.5px] text-dim">
            {linked.map((id) => (
              <div key={id} className="flex gap-2.5 overflow-hidden whitespace-nowrap">
                <span className="w-[30px] shrink-0 font-mono text-[11px]">#{id}</span>
                <span className="truncate">{itemName(map.notes.find((n) => n.id === id))}</span>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="mt-3.5 grid grid-cols-2 gap-1.5 px-5">{rows}</div>
    </>
  );
}

function PhoneMap({
  map,
  canvas,
  changes,
  current,
  onStep,
  onNote,
  onLink,
  onOpen,
  onPick,
  full,
}: {
  map: MapView;
  canvas: React.ReactNode;
  changes: MapChange[];
  current: MapChange | undefined;
  onStep: (by: 1 | -1) => void;
  onNote: () => void;
  onLink: () => void;
  onOpen: () => void;
  onPick: () => void;
  full: React.ReactNode;
}) {
  useOwnMenu(true);
  const at = current ? changes.indexOf(current) : -1;
  const item = current && [...map.notes, ...map.frames].find((i) => i.id === current.item);
  const cell =
    "flex h-[52px] items-center justify-center gap-2 rounded-[calc(var(--radius)*1.4)] border border-line bg-raised text-[15px] active:bg-line [&>svg]:size-[18px] [&>svg]:text-dim";
  return (
    <>
      {canvas}
      <div className="flex h-11 shrink-0 items-center gap-1.5 border-t border-line bg-background pr-1 pl-4 whitespace-nowrap">
        <button type="button" onClick={onPick} className="flex items-center gap-1.5 text-sm">
          <span className="font-mono text-dim">{map.project}</span>
          <span className="text-line">/</span>
          <span className="font-medium">{map.name}</span>
          <ChevronDown className="size-3.5 text-dim" />
        </button>
        {changes.length > 0 && (
          <span className="ml-auto flex items-center text-[13px] text-dim">
            <span className="font-mono text-foreground">{at + 1}</span>&nbsp;of&nbsp;
            <span className="font-mono text-foreground">{changes.length}</span>&nbsp;changes
            <button
              type="button"
              aria-label="The change before"
              onClick={() => onStep(-1)}
              className="flex size-11 items-center justify-center text-foreground"
            >
              <ChevronLeft className="size-[22px]" />
            </button>
            <button
              type="button"
              aria-label="The next change"
              onClick={() => onStep(1)}
              className="-ml-2 flex size-11 items-center justify-center text-foreground"
            >
              <ChevronRight className="size-[22px]" />
            </button>
          </span>
        )}
      </div>
      {current && (
        <div className="grid grid-cols-[24px_1fr] gap-x-2.5 bg-background px-4 pt-0.5 pb-3.5">
          <span className="mt-px">
            <Num n={at + 1} out={current.what === "removed"} />
          </span>
          <div>
            <div className="text-[15px] leading-[1.38]">{changeWords(current, item)}</div>
            <div className="mt-1 text-[12.5px] text-dim">
              {changeMeta(current, map).join(" · ")}
            </div>
          </div>
        </div>
      )}
      <div className="grid shrink-0 grid-cols-[1fr_1fr_1fr_64px] gap-1.5 border-t border-line bg-surface px-2.5 pt-2 pb-[calc(0.5rem+var(--deck-bottom))]">
        <button type="button" className={cell} onClick={onNote}>
          <Plus />
          Note
        </button>
        <button type="button" className={cell} onClick={onLink}>
          <Link2 />
          Link
        </button>
        <button type="button" className={cell} onClick={onOpen}>
          <Maximize2 />
          Open
        </button>
        <BarMenuButton className="h-[52px] w-auto border-key bg-key text-key-foreground" />
      </div>
      {full}
    </>
  );
}
