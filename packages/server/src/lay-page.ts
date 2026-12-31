// Makes a page file quick to open. A page often holds its pictures and clips as data: addresses, so
// nothing of it shows until all of it has come. Here each heavy one becomes a file of its own beside
// the page, which the browser fetches when the page wants it. What cannot be taken out, such as
// data inside a script, stays, and a page still heavy after that is read in by a loader that says
// how far it is. The page also gets a few lines that tell Showby how its loading goes.
//
// Everything works on bytes, one character for each, so a page's own encoding never matters.
import { FRAME_STYLE } from "./files.ts";

/** The folder beside a page for what was taken out of it. PartPath keeps a page's own files out. */
export const TAKEN = "showby~";
/** Raise it when what is made of a page changes, so pages kept from before are made again. */
export const LAY_VERSION = 2;
/** A data: address with fewer base64 characters than this costs less inside than as a request. */
const MIN_TAKEN = 16 * 1024;
/** A page with more than this left in it is read in by the loader. */
export const HEAVY_BYTES = 1024 ** 2;

export interface TakenPart {
  name: string;
  mime: string;
  bytes: Uint8Array;
}

export interface LaidPage {
  /** What the frame opens. */
  entry: Uint8Array;
  /** What was taken out of the page, and the page itself when the entry is its loader. */
  parts: TakenPart[];
  runs: boolean;
}

const has = (text: string, ...words: string[]) => words.some((word) => text.includes(word));

/** It draws in a loop, makes sound, reads a gamepad or plays media as soon as it opens, so it waits
 * for the person to start it. Told from the files, so an agent marks nothing; a wrong "runs" costs
 * one press. */
export function runsByItself(html: string, scripts = ""): boolean {
  if (/<(?:video|audio)\b[^>]*\bautoplay\b/i.test(html)) return true;
  if (!/<script\b/i.test(html)) return false;
  const either = (...words: string[]) => has(html, ...words) || has(scripts, ...words);
  if (either("AudioContext", "WebAssembly", "getGamepads")) return true;
  const canvas = /<canvas\b/i.test(html) || either("getContext(");
  if (either("requestAnimationFrame")) return canvas || either("keydown", "keyup");
  // The loop may be in a script fetched from elsewhere.
  return canvas && /<script\b[^>]*\bsrc\s*=/i.test(html);
}

export function layPage(bytes: Uint8Array, scripts = ""): LaidPage {
  const heavy = heavyData(bytes);
  // The page as text, each heavy address a short mark, so nothing below reads megabytes of base64.
  let text = "";
  let from = 0;
  heavy.forEach((data, i) => {
    text += latin1(bytes, from, data.start) + mark(i);
    from = data.end;
  });
  text += latin1(bytes, from, bytes.length);

  const taken = new Map<number, string>();
  const parts: TakenPart[] = [];
  // Under a <base>, an address beside the page would lead elsewhere.
  const rebased = /<base\b/i.test(text);
  const address = (whole: string, i: string): string => {
    if (rebased) return whole;
    const { mime, data, end } = heavy[Number(i)]!;
    let name = taken.get(Number(i));
    if (name === undefined) {
      const decoded = fromBase64(bytes, data, end);
      if (!decoded) return whole;
      name = `${taken.size + 1}`;
      taken.set(Number(i), name);
      parts.push({ name, mime, bytes: decoded });
    }
    return `${TAKEN}/${name}`;
  };
  const laid = rewrite(text, address);
  const runs = runsByItself(laid, scripts);

  const charset = /<meta[^>]*\bcharset\s*=\s*["']?([\w-]+)/i.exec(laid)?.[1] ?? "utf-8";
  const size = laid.length + heavy.reduce((n, d, i) => n + (taken.has(i) ? 0 : d.end - d.start), 0);
  const whole = (html: string) => {
    const pieces: Uint8Array[] = [];
    let at = 0;
    for (const found of html.matchAll(MARK)) {
      const { start, end } = heavy[Number(found[1])]!;
      pieces.push(toBytes(html.slice(at, found.index)), bytes.subarray(start, end));
      at = found.index + found[0].length;
    }
    pieces.push(toBytes(html.slice(at)), FRAME_STYLE);
    return joined(pieces);
  };
  if (size <= HEAVY_BYTES) {
    const at = scriptPlace(laid);
    const html = `${laid.slice(0, at)}<script>(()=>{${TELL}})()</script>${laid.slice(at)}`;
    return { entry: whole(html), parts, runs };
  }
  const page = whole(laid);
  parts.push({ name: "page.html", mime: "text/html", bytes: page });
  return { entry: toBytes(loader(page.length, charset)), parts, runs };
}

/** In an opaque frame even reading window.localStorage can throw. Keep each
 * store in this document alone, with both getItem and property access. */
const STORAGE = `for(const name of ["localStorage","sessionStorage"]){
try{void window[name];continue}catch{}
try{
const data=Object.create(null);
const api={__proto__:null,
get length(){return Object.keys(data).length},
key:i=>Object.keys(data)[i]??null,
getItem:k=>data[k]??null,setItem:(k,v)=>{data[k]=String(v)},
removeItem:k=>{delete data[k]},clear:()=>{for(const k of Object.keys(data))delete data[k]}};
Object.defineProperty(window,name,{configurable:true,value:new Proxy(data,{
get:(d,k)=>k in api?api[k]:d[k],set:(d,k,v)=>{d[k]=String(v);return true}
})})
}catch{}
}`;

/** In the page's frame: tells Showby how far the page is, until it is whole, and lets the pages that
 * draw their pictures on a canvas go on doing so. The frame has an origin of its own, so its files
 * count as another site's unless they are asked for with CORS, which a picture made by a script
 * would not do. */
const TELL = `document.currentScript.remove();
${STORAGE}
let bytes=null;
const root=/^.*?\\/api\\/pages\\/[^/]+\\//.exec(location.href)?.[0];
const tell=state=>{
const pictures=[...document.images].filter(i=>i.loading!=="lazy"&&(i.src||i.srcset));
parent.postMessage({showbyPage:{state,painted:performance.getEntriesByName("first-contentful-paint").length>0,
...(bytes?{unit:"bytes",done:bytes[0],total:bytes[1]}:{unit:"files",done:pictures.filter(i=>i.complete).length,total:pictures.length})}},"*")};
const timer=setInterval(()=>{
const over=!bytes&&document.readyState==="complete";
tell(over?"ready":"loading");if(over)clearInterval(timer)},200);
tell("loading");
if(root)for(const each of [HTMLImageElement,HTMLMediaElement]){
const src=Object.getOwnPropertyDescriptor(each.prototype,"src");
Object.defineProperty(each.prototype,"src",{...src,set(value){
try{if(this.crossOrigin===null&&new URL(value,document.baseURI).href.startsWith(root))this.crossOrigin="anonymous"}catch{}
src.set.call(this,value)}})}`;

/** Reads the page in as it comes, so what is there already shows, and says how many bytes have. */
const loader = (size: number, charset: string) => `<!doctype html>
<meta charset="utf-8"><script>(()=>{${TELL}
(async()=>{
bytes=[0,${size}];
try{
const response=await fetch("${TAKEN}/page.html");
if(!response.ok)throw 0;
const reader=response.body.getReader(),text=new TextDecoder(${JSON.stringify(charset)});
document.open();
for(;;){
const {done,value}=await reader.read();
if(done)break;
bytes[0]+=value.length;
document.write(text.decode(value,{stream:true}))}
document.write(text.decode());
bytes=null;
document.close()
}catch{clearInterval(timer);tell("failed")}
})()})()</script>
`;

/** Where a script may go first: after the encoding, which a browser looks for in the first bytes, or
 * else after the doctype, so the page's mode stays as it was. */
function scriptPlace(html: string): number {
  const head = html.slice(0, 2048).split(/<script\b/i, 1)[0]!;
  const found =
    /<meta[^>]*\bcharset\b[^>]*>/i.exec(head) ??
    /^(?:\xef\xbb\xbf)?(?:\s|<!--[\s\S]*?-->)*<!doctype[^>]*>/i.exec(head) ??
    /^\xef\xbb\xbf/.exec(head);
  return found ? found.index + found[0].length : 0;
}

interface HeavyData {
  /** The address in the page's bytes, and where its base64 starts. */
  start: number;
  data: number;
  end: number;
  mime: string;
}

const BASE64 = new Int8Array(256).fill(-1);
[..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"].forEach((letter, value) => {
  BASE64[letter.charCodeAt(0)] = value;
});

/** The page's heavy base64 data: addresses. */
function heavyData(bytes: Uint8Array): HeavyData[] {
  const found: HeavyData[] = [];
  let from = 0;
  for (;;) {
    const at = bytes.indexOf(0x3b, from); // ;
    if (at < 0) return found;
    from = at + 1;
    if (latin1(bytes, at, at + 8).toLowerCase() !== ";base64,") continue;
    const before = latin1(bytes, Math.max(0, at - 200), at);
    const type = /data:([a-z]+\/[a-z0-9.+-]+)(?:;[a-z0-9=-]+)*$/i.exec(before);
    if (!type) continue;
    const data = at + 8;
    let end = data;
    while (end < bytes.length && BASE64[bytes[end]!]! >= 0) end++;
    while (end < bytes.length && bytes[end] === 0x3d) end++; // =
    from = end;
    if (end - data < MIN_TAKEN) continue;
    found.push({ start: at - type[0].length, data, end, mime: type[1]!.toLowerCase() });
  }
}

/** Undefined for base64 no browser would take either. */
function fromBase64(bytes: Uint8Array, start: number, end: number): Uint8Array | undefined {
  while (end > start && bytes[end - 1] === 0x3d) end--;
  const length = end - start;
  if (length % 4 === 1) return undefined;
  const out = new Uint8Array(Math.floor((length * 3) / 4));
  let bits = 0;
  let held = 0;
  let at = 0;
  for (let i = start; i < end; i++) {
    bits = ((bits << 6) | BASE64[bytes[i]!]!) & 0xffffff;
    held += 6;
    if (held >= 8) {
      held -= 8;
      out[at++] = (bits >> held) & 0xff;
    }
  }
  return out;
}

const mark = (i: number) => `\0showby${i}\0`;
// oxlint-disable-next-line no-control-regex -- no page holds a NUL, so a mark is never its text
const MARK = /\0showby(\d+)\0/g;
// oxlint-disable-next-line no-control-regex
const ONLY_MARK = /^\s*\0showby(\d+)\0\s*$/;

/** The elements whose address is only ever shown or run, never read by the page as it is written. */
const SHOWS = new Set(["img", "video", "audio", "source", "track", "script", "link", "image"]);
/** Of those, the ones that can ask with CORS. */
const CORS = new Set(["img", "video", "audio", "script", "link"]);
const VALUE = String.raw`("[^"]*"|'[^']*'|[^\s"'>]+)`;
const ADDRESS = new RegExp(String.raw`(\s(src|poster|href|xlink:href)\s*=\s*)${VALUE}`, "gi");
const STYLED = new RegExp(String.raw`(\sstyle\s*=\s*)${VALUE}`, "gi");

/** Goes through the page's tags and styles, and gives each heavy address there its new one. Scripts,
 * comments and words stay as they are. */
function rewrite(text: string, address: (whole: string, i: string) => string): string {
  const out: string[] = [];
  let at = 0;
  const keepTo = (end: number) => {
    out.push(text.slice(at, end));
    at = end;
  };
  for (;;) {
    const open = text.indexOf("<", at);
    if (open < 0) break;
    keepTo(open);
    if (text.startsWith("<!--", open)) {
      const end = text.indexOf("-->", open + 4);
      keepTo(end < 0 ? text.length : end + 3);
      continue;
    }
    const name = /^<([a-z][^\s/>]*)/i.exec(text.slice(open, open + 40))?.[1]?.toLowerCase();
    const end = name ? tagEnd(text, open) : -1;
    if (!name || end < 0) {
      keepTo(open + 1);
      continue;
    }
    out.push(rewriteTag(text.slice(open, end), name, address));
    at = end;
    if (name !== "script" && name !== "style" && name !== "textarea" && name !== "title") continue;
    const close = new RegExp(`</${name}`, "gi");
    close.lastIndex = at;
    const until = close.exec(text)?.index ?? text.length;
    if (name === "style") {
      out.push(text.slice(at, until).replace(MARK, address));
      at = until;
    } else keepTo(until);
  }
  keepTo(text.length);
  return out.join("");
}

function tagEnd(text: string, open: number): number {
  let quote = "";
  for (let i = open; i < text.length; i++) {
    const letter = text[i]!;
    if (quote) {
      if (letter === quote) quote = "";
    } else if (letter === '"' || letter === "'") quote = letter;
    else if (letter === ">") return i + 1;
  }
  return -1;
}

function rewriteTag(
  tag: string,
  name: string,
  address: (whole: string, i: string) => string,
): string {
  let out = tag.replace(
    STYLED,
    (_, start: string, value: string) => start + value.replace(MARK, address),
  );
  if (!SHOWS.has(name)) return out;
  let beside = false;
  out = out.replace(ADDRESS, (whole, start: string, attribute: string, quoted: string) => {
    const value = /^["']/.test(quoted) ? quoted.slice(1, -1) : quoted;
    const marked = ONLY_MARK.exec(value);
    const now = marked ? address(value, marked[1]!) : value;
    // Asked for with CORS, a picture from beside the page can still be read back from a canvas.
    if (attribute.toLowerCase() !== "poster" && isBeside(now)) beside = true;
    return now === value ? whole : `${start}"${now}"`;
  });
  if (!beside || !CORS.has(name) || /\scrossorigin\b/i.test(tag)) return out;
  if (name === "link" && !/\srel\s*=\s*["']?stylesheet/i.test(tag)) return out;
  const after = name.length + 1;
  return `${out.slice(0, after)} crossorigin="anonymous"${out.slice(after)}`;
}

/** An address beside the page: no other site, no data: address, no mark of one, no place in the page. */
const isBeside = (address: string) =>
  // oxlint-disable-next-line no-control-regex
  !/^\s*([a-z][a-z0-9+.-]*:|\/|#|\0|$)/i.test(address);

const CHUNK = 8192;

/** One character for each byte, exactly. */
function latin1(bytes: Uint8Array, start: number, end: number): string {
  const pieces: string[] = [];
  for (let at = start; at < end; at += CHUNK) {
    pieces.push(String.fromCharCode(...bytes.subarray(at, Math.min(end, at + CHUNK))));
  }
  return pieces.join("");
}

function toBytes(text: string): Uint8Array {
  const out = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) out[i] = text.charCodeAt(i);
  return out;
}

export function joined(pieces: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(pieces.reduce((n, piece) => n + piece.length, 0));
  let at = 0;
  for (const piece of pieces) {
    out.set(piece, at);
    at += piece.length;
  }
  return out;
}
