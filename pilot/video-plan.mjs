// Times are relative to the first video frame, in seconds. No server identifiers.
export const fps = 30;
export function check(ok, code = 'plan') {
  if (!ok) throw new Error(code);
}
function stem(file) {
  check(typeof file === 'string' && /^[^/\\\x00-\x1f]{1,180}\.(mp4|mov|m4v)$/i.test(file), 'name');
  return file.normalize('NFC').replace(/\.(mp4|mov|m4v)$/i, '').toLowerCase();
}
function text(value, limit) {
  check(typeof value === 'string' && value.trim() && value.length <= limit);
  return value.trim().replace(/\s+/gu, ' ');
}
export function readPlan(raw) {
  check(typeof raw === 'string' && raw.length <= 64000);
  const p = JSON.parse(raw);
  check(p?.version === 1 && ['reel', 'story'].includes(p.format));
  check(Object.keys(p).every(k => ['version','format','title','clips','captions'].includes(k)));
  check(Array.isArray(p.clips) && p.clips.length > 0 && p.clips.length <= 24);
  let frames = 0;
  const clips = p.clips.map(c => {
    check(c && Object.keys(c).every(k => ['file','in','out','duration','audio'].includes(k)));
    const name = stem(c.file).replace(/^gi-proxy-/, '').replace(/\.(mov|mp4|m4v)$/, '');
    check(name && !name.startsWith('gi-proxy-'), 'name');
    check([c.in,c.out,c.duration].every(Number.isFinite) && c.in >= 0 &&
      c.out <= c.duration && c.duration <= 86400 && c.out-c.in >= 0.2, 'time');
    check(c.audio === undefined || c.audio === 'keep', 'audio');
    const count = Math.round((c.out-c.in)*fps);
    const start = frames;
    frames += count;
    return {name, start, count, from:c.in, to:c.out, duration:c.duration};
  });
  check(frames <= fps*(p.format === 'story' ? 15 : 60), 'length');
  let last = 0;
  const captions = p.captions === undefined ? [] : p.captions;
  check(Array.isArray(captions) && captions.length <= 120);
  return {clips, frames, title:p.title === undefined ? '' : text(p.title,60),
    captions:captions.map(c => {
      check(Array.isArray(c) && c.length === 3);
      const [a,b,line] = c;
      check(Number.isFinite(a) && Number.isFinite(b) && a >= last && a < b && b <= frames/fps+0.001, 'time');
      last = b;
      return [a,b,text(line,90)];
    })};
}
export function bindOriginals(plan, files) {
  const sources = new Map();
  for (const file of files) {
    const key = stem(file.name);
    check(!key.startsWith('gi-proxy-'), 'proxy');
    check(!sources.has(key), 'duplicate');
    sources.set(key,file);
  }
  check(sources.size === new Set(plan.clips.map(c => c.name)).size, 'files');
  return plan.clips.map(c => {
    check(sources.has(c.name),'files');
    return {...c, file:sources.get(c.name)};
  });
}
export function validateSource(clip, {width, height, duration, hdr}) {
  check(!hdr,'hdr');
  check(Math.min(width,height) >= 1080 && Math.max(width,height) >= 1920,'small');
  check(Math.abs(clip.duration-duration) <= 0.15 && clip.to <= duration+0.035,'duration');
}

// Share only the edit decisions. The fragment never needs a server request.
export function planFromLink(hash) {
  if (!hash) return '';
  if (hash === '#test') return JSON.stringify({version:1,format:'reel',
    clips:[{file:'GI-test.mp4',in:1,out:5,duration:6}],captions:[[0,4,'Veikia!']]});
  check(hash.length <= 64003 && /^#p=[A-Za-z0-9_-]+$/.test(hash));
  const binary = atob(hash.slice(3).replace(/-/g,'+').replace(/_/g,'/'));
  const raw = new TextDecoder('utf-8',{fatal:true}).decode(Uint8Array.from(binary,c=>c.charCodeAt(0)));
  readPlan(raw);
  return raw;
}
