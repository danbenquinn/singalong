/* Singalong – a lyrics-and-chords teleprompter: load a song, show it big, keep the current line at the focus position.
   Plain JavaScript, no libraries. Read top to bottom; each section is labelled. */

'use strict';

/* =====================================================================
   1. SONG FILE PARSING
   A song file is:  front matter (key: value lines)  ---  body
   Body lines are one of: blank, [Section label], chord line, lyric line.
   A chord line directly above a lyric line belongs to it.
   A bare section label ("[Chorus]" with nothing under it) means "sing it
   again": the lines written under the last [Chorus] are repeated there.
   A chord line with "[Instrumental]" under it is an instrumental line: the
   chords are played, "[Instrumental]" sits where the lyrics would be.
   lyric-alignment-builder/songfile.py follows the same rules; keep them in step.
   ===================================================================== */

// What counts as a chord token: root (A–G, optional # or b), a short suffix, optional /bass.
const CHORD_RE = /^[A-G][#b]?(?:maj|min|m|M|dim|aug|sus|add|\+|°|ø|[0-9])*[0-9]*(?:sus[24]|add[0-9]+|[b#][0-9]+)*(?:\/[A-G][#b]?)?$/;

// Chords may be wrapped in parentheses, "(A7)", and a parenthesised group may be repeated: "(Gm A) x3"
// means Gm A Gm A Gm A. The parentheses say exactly which chords repeat.
const REPEAT_RE = /^[x×](\d+)$/i;
const chordCore = t => t.replace(/^\(+/, '').replace(/\)+$/, '');

function isChordLine(line) {
  const tokens = line.trim().split(/\s+/);
  if (tokens.length === 0 || tokens[0] === '') return false;
  // Allow a few non-chord markers that often appear on chord lines
  return tokens.every(t => CHORD_RE.test(chordCore(t)) || REPEAT_RE.test(t) || t === '|' || t === 'N.C.' || t === '(' || t === ')');
}

function parseChordLine(line) {
  // Returns [{col, name}] — col is the character column the chord sits over
  const chords = [];
  const re = /\S+/g;
  let m;
  while ((m = re.exec(line)) !== null) chords.push({ col: m.index, name: m[0] });
  return chords;
}

function parseSong(text) {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\t/g, '    ').split('\n');
  const meta = {};
  let i = 0;

  // Front matter: "key: value" lines until a line that is just ---
  while (i < lines.length && lines[i].trim() !== '---') {
    const m = lines[i].match(/^\s*([\w-]+)\s*:\s*(.*)$/);
    if (m) meta[m[1].toLowerCase()] = m[2].trim();
    i++;
  }
  i++; // skip the ---
  meta.tags = (meta.tags || '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);

  // Body → a list of "blocks": {type:'label', text} | {type:'gap'} | {type:'line', chords, text, repeat?}
  const blocks = [];
  const isLabel = l => /^\s*\[.+\]\s*$/.test(l);
  const sections = {};      // label (lower case) → the line blocks written under it last time
  let current = null;       // {label, lines} of the section being read, until a blank line or label
  const closeSection = () => { if (current && current.lines.length) sections[current.label] = current.lines; current = null; };
  const addLine = b => { blocks.push(b); if (current) current.lines.push(b); };
  while (i < lines.length) {
    const line = lines[i];
    const next = lines[i + 1];
    if (line.trim() === '') {
      closeSection();
      if (blocks.length && blocks[blocks.length - 1].type !== 'gap') blocks.push({ type: 'gap' });
      i++;
    } else if (isLabel(line)) {
      closeSection();
      const text = line.trim().slice(1, -1);
      const key = text.trim().toLowerCase();
      blocks.push({ type: 'label', text });
      const bare = next === undefined || next.trim() === '' || isLabel(next);
      if (bare && sections[key]) sections[key].forEach(b => blocks.push({ ...b, repeat: true }));
      else current = { label: key, lines: [] };
      i++;
    } else if (isChordLine(line) && next !== undefined && /^\s*\[instrumental\]\s*$/i.test(next)) {
      addLine({ type: 'line', chords: parseChordLine(line), text: '', instrumental: true });
      i += 2;
    } else if (isChordLine(line)) {
      const chords = parseChordLine(line);
      const nextIsLyric = next !== undefined && next.trim() !== '' && !isChordLine(next) && !isLabel(next);
      if (nextIsLyric) {
        addLine({ type: 'line', chords, text: next.replace(/\s+$/, '') });
        i += 2;
      } else {
        addLine({ type: 'line', chords, text: '' });   // chords with no lyric (intro, outro…)
        i++;
      }
    } else {
      addLine({ type: 'line', chords: [], text: line.replace(/\s+$/, '') });
      i++;
    }
  }
  closeSection();
  return { meta, blocks };
}

/* =====================================================================
   1b. MUSIC: note names, keys, transposition
   Every note is a number 0–11 (C=0 … B=11); a melody note also has an
   octave, so C4 = 4*12+0 = 48. Transposing adds a number of semitones,
   then the result is spelled with sharps or flats to suit the key.
   ===================================================================== */

const NOTE_INDEX = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const SHARP_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const FLAT_NAMES  = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];
// The 12 keys as offered in the dropdown, with the usual guitar-friendly spellings
const KEYS = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'F#', 'G', 'Ab', 'A', 'Bb', 'B'];
const FLAT_KEYS = new Set(['F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb']);

function noteToIndex(name) {           // "F#" → 6, "Bb" → 10
  let n = NOTE_INDEX[name[0].toUpperCase()];
  if (n === undefined) return null;
  if (name[1] === '#') n += 1;
  if (name[1] === 'b') n -= 1;
  return (n + 12) % 12;
}
function spell(index, useFlats) { return (useFlats ? FLAT_NAMES : SHARP_NAMES)[(index % 12 + 12) % 12]; }

function keyRoot(key) {                // "Am" → "A" (we only care about the tonic letter)
  const m = (key || 'C').match(/^[A-G][#b]?/);
  return m ? m[0] : 'C';
}

// Scientific pitch ("C4", "F#5") ↔ MIDI-style number
function pitchToNumber(p) {
  const m = (p || '').trim().match(/^([A-G][#b]?)(-?\d)$/i);
  if (!m) return null;
  return (Number(m[2]) + 1) * 12 + noteToIndex(m[1]);
}
function numberToPitch(n, useFlats) {
  return spell(n % 12, useFlats) + (Math.floor(n / 12) - 1);
}

// Move one note name by `semis` semitones and `letters` letter names (key G → D: 7 semitones, 3 letters). Moving by letters as well keeps each chord's spelling relative to
// the key: Eb in G becomes Bb in D, never A#. Falls back to the key's sharps/flats when the letter move
// would need a double sharp or flat.
const LETTERS = 'CDEFGAB';
function moveNote(note, semis, letters, useFlats) {
  const target = (noteToIndex(note) + semis + 1200) % 12;
  if (letters === null) return spell(target, useFlats);
  const letter = LETTERS[(LETTERS.indexOf(note[0]) + letters + 700) % 7];
  let acc = (target - NOTE_INDEX[letter] + 1200) % 12;
  if (acc > 6) acc -= 12;
  if (acc === 0) return letter;
  if (acc === 1) return letter + '#';
  if (acc === -1) return letter + 'b';
  return spell(target, useFlats);
}
// Shift one chord symbol by `semis` (and `letters`, see moveNote), for the target key. Handles Am7, Dsus4, G/B.
// With no shift at all the chord is shown exactly as typed.
function transposeChord(name, semis, useFlats, letters = null) {
  if (semis === 0 && letters === 0) return name;
  const core = chordCore(name);                          // "(Gm" → "Gm": parentheses stay where they are
  const m = core.match(/^([A-G][#b]?)([^/]*)(?:\/([A-G][#b]?))?$/);
  if (!m) return name;                                   // N.C., |, x3 etc. pass through
  let out = moveNote(m[1], semis, letters, useFlats) + m[2];
  if (m[3]) out += '/' + moveNote(m[3], semis, letters, useFlats);
  return name.match(/^\(*/)[0] + out + name.match(/\)*$/)[0];
}

// Semitones from the song's key to a target key, chosen as the smallest move (−5 … +6)
function semitonesBetween(fromKey, toKey) {
  let d = (noteToIndex(keyRoot(toKey)) - noteToIndex(keyRoot(fromKey)) + 12) % 12;
  if (d > 6) d -= 12;
  return d;
}

// Melody range without octave numbers, since people sing the same tune an octave apart: the lowest and
// highest note names plus the span, e.g. "A–Bb, 9th". The span comes from the semitone distance (13 = an
// octave and a half step = a 9th), so it's the same in every key. The song file keeps exact pitches (A3, Bb4).
const SPAN_NUMBER = [1, 2, 2, 3, 3, 4, 5, 5, 6, 6, 7, 7];   // semitones within an octave → interval number (tritone → 5th)
function rangeText(meta, semis, useFlats) {
  const lo = pitchToNumber(meta.low), hi = pitchToNumber(meta.high);
  if (lo === null || hi === null) return '';
  const a = numberToPitch(lo + semis, useFlats), b = numberToPitch(hi + semis, useFlats);
  const d = Math.max(0, hi - lo);
  const n = SPAN_NUMBER[d % 12] + 7 * Math.floor(d / 12);
  const ordinal = n + (n % 100 >= 11 && n % 100 <= 13 ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th'));
  const span = d === 0 ? 'one note' : d % 12 === 0 ? (d === 12 ? 'octave' : d / 12 + ' octaves') : ordinal;
  return a.replace(/-?\d+$/, '') + '–' + b.replace(/-?\d+$/, '') + ', ' + span;
}

/* =====================================================================
   2. LAYOUT
   Phones are narrow, so a long lyric line is wrapped onto several screen
   rows at word boundaries. Each chord travels with the character it sits
   over, so wrapping never breaks alignment. All widths are in "ch"
   (one monospace character), which makes the maths exact.
   ===================================================================== */

let currentSemis = 0;      // transposition in semitones from the song's written key
let currentFlats = false;  // spell with flats (true) or sharps (false) in the current key
let currentLetters = 0;    // letter names from the written key's tonic to the shown key's (G → D: 3)
let wordCount = 0;         // total number of words (progress-pointer stops) in the song
let rowEls = [];           // one entry per screen row: {el, firstWord, lastWord}
let wordTexts = [];        // for each word: its text as typed ('' for instrumental rows) — checked against the timing file
let wordLine = [];         // for each word: which source line (as typed in the file) it is on
let lineWords = [];        // for each source line: how many words it has (auto-scroll pacing)
let lineChords = [];       // for each source line: how many chords sit over it, and whether it has lyrics
let leadSecs = {};         // Even pacing: word index → seconds, for the chords-only rows before the first lyric

function measureColumns() {
  // How many monospace characters fit across the song area?
  const song = document.getElementById('song');
  const probe = document.createElement('span');
  probe.textContent = 'MMMMMMMMMM';
  probe.style.visibility = 'hidden';
  probe.style.position = 'absolute';
  song.appendChild(probe);
  const chWidth = probe.getBoundingClientRect().width / 10;
  song.removeChild(probe);
  let usable = song.clientWidth - 20; // minus padding
  if (pageCols > 1) {                  // a one-page song in columns: the width of one column
    const gap = parseFloat(getComputedStyle(song).columnGap) || 0;
    usable = (usable - gap * (pageCols - 1)) / pageCols;
  }
  return Math.max(10, Math.floor(usable / chWidth));
}

function wrapLine(text, maxCols) {
  // Split a lyric line into rows [{start, end}] of at most maxCols characters, breaking at spaces.
  const rows = [];
  let start = 0;
  while (start < text.length) {
    if (text.length - start <= maxCols) { rows.push({ start, end: text.length }); break; }
    let brk = text.lastIndexOf(' ', start + maxCols);
    if (brk <= start) brk = start + maxCols;          // one giant word: hard break
    rows.push({ start, end: brk });
    start = brk;
    while (text[start] === ' ') start++;              // drop the space at the wrap point
  }
  if (rows.length === 0) rows.push({ start: 0, end: 0 });
  return rows;
}

function placeChords(chords, rowStart, rowEnd, rangeStart = rowStart) {
  // Chords anchored inside [rangeStart, rowEnd) go on this row, positioned relative to rowStart,
  // shifted right only when they would overlap the previous chord.
  const placed = [];
  let minLeft = 0;
  for (const c of chords) {
    if (c.col < rangeStart || c.col >= rowEnd) continue;
    const left = Math.max(c.col - rowStart, minLeft, 0);
    placed.push({ left, name: c.name });
    minLeft = left + c.name.length + 1;
  }
  return placed;
}

// Chords typed past the end of the lyric hang off the last row. If they would run off the side of the
// screen, start the last row at a later space so they fit (whatever still doesn't fit wraps, see wrapChords).
function fitTrailingChords(rows, text, chords, maxCols) {
  const last = rows[rows.length - 1];
  const reach = Math.max(0, ...chords.filter(c => c.col >= last.start).map(c => c.col + c.name.length));
  if (reach - last.start <= maxCols) return rows;
  for (let s = last.start + 1; s < text.length; s++) {
    if (text[s] !== ' ') continue;
    let next = s;
    while (text[next] === ' ') next++;
    if (next >= text.length) break;
    if (reach - next <= maxCols) {
      rows[rows.length - 1] = { start: last.start, end: s };
      rows.push({ start: next, end: text.length });
      break;
    }
  }
  return rows;
}

// Split placed chords [{left, name}] into the ones that fit on the row and rows of the rest, each of those
// starting at the left edge. A parenthesised group and its "x3" never split.
function wrapChords(placed, maxCols) {
  // Bar lines: a closing "|" that runs off the edge is dropped (the next row opens with one anyway),
  // and a "|" wraps together with the chord after it, so a measure is never split from its bar.
  const lastC = placed[placed.length - 1];
  if (placed.length > 1 && lastC.name === '|' && lastC.left + 1 > maxCols) placed = placed.slice(0, -1);
  const units = [];
  for (let i = 0; i < placed.length; i++) {
    const u = [placed[i]];
    while (u[u.length - 1].name === '|' && i + 1 < placed.length) u.push(placed[++i]);
    if (placed[i].name.startsWith('(') && !placed[i].name.endsWith(')'))
      while (i + 1 < placed.length && !u[u.length - 1].name.endsWith(')')) u.push(placed[++i]);
    while (i + 1 < placed.length && REPEAT_RE.test(placed[i + 1].name)) u.push(placed[++i]);
    units.push(u);
  }
  const end = u => u[u.length - 1].left + u[u.length - 1].name.length;
  const first = units.findIndex(u => end(u) > maxCols);
  if (first < 0) return { fit: placed, more: [] };
  const fit = units.slice(0, first).flat(), more = [];
  let line = null, offset = 0;
  for (const u of units.slice(first)) {
    if (!line || end(u) - offset > maxCols) { line = []; more.push(line); offset = u[0].left; }
    for (const c of u) line.push({ left: c.left - offset, name: c.name });
  }
  return { fit, more };
}
function addChordRows(container, more) {      // the wrapped chords: chord-only rows, not stops for the pointer
  for (const line of more) {
    const row = el('div', 'row instr cont');
    for (const c of line) row.appendChild(chordEl(c));
    container.appendChild(row);
  }
}

// One-page songs (`layout: page` in the song file): short songs shown whole, from the top of the screen.
// To fit, the text may shrink a little (to 80% of your size, not below 16px) and, on a screen wider than
// it is tall, run in 2 or 3 columns. If it still doesn't fit, the song simply scrolls like any other.
const isPage = song => (song && song.meta.layout || '').toLowerCase() === 'page';
let pageFit = false;        // the current song is a page song that fits: drawn whole, nothing scrolls
let pageCols = 1;           // columns it is drawn in
function setPageCols(c) {
  pageCols = c;
  const el = document.getElementById('song');
  el.style.columnCount = c > 1 ? String(c) : '';
  el.classList.toggle('cols', c > 1);
}
function renderSong(song) {
  const root = document.documentElement.style;
  const vp = document.getElementById('viewport'), el = document.getElementById('song');
  const size = getFontSize();
  pageFit = false;
  setPageCols(1);
  root.setProperty('--font-size', size + 'px');
  el.classList.toggle('page', isPage(song));       // (keeps clear of the play button: the text starts at the top)
  if (isPage(song)) {
    const floor = Math.min(size, Math.max(16, Math.round(size * 0.8)));
    const maxCols = vp.clientWidth > vp.clientHeight ? 3 : 1;
    search: for (let px = size; px >= floor; px--) {          // biggest text first, then fewest columns
      root.setProperty('--font-size', px + 'px');
      for (let c = 1; c <= maxCols; c++) {
        setPageCols(c);
        renderSongOnce(song);
        if (el.offsetHeight <= vp.clientHeight - 16) { pageFit = true; break search; }
      }
    }
    if (pageFit) return;
    el.classList.remove('page');
    setPageCols(1);
    root.setProperty('--font-size', size + 'px');
  }
  renderSongOnce(song);
}
function renderSongOnce(song) {
  const container = document.getElementById('song');
  container.innerHTML = '';
  rowEls = [];
  wordCount = 0;
  wordLine = [];
  lineWords = [];
  wordTexts = [];
  lineChords = [];
  const maxCols = measureColumns();

  const page = isPage(song);
  song.blocks.forEach((b, k) => {   // (a one-page song shows a repeated section as just its label)
    b.again = page && b.type === 'label' && !!song.blocks[k + 1] && !!song.blocks[k + 1].repeat;
    b.skip = page && b.repeat;
  });
  for (const b of song.blocks) {
    if (b.skip) continue;
    if (b.type === 'gap') { container.appendChild(el('div', 'gap')); continue; }
    if (b.type === 'label') { container.appendChild(el('div', 'label', b.again ? b.text + ' (again)' : b.text)); continue; }

    // Chords as displayed in the current key (columns unchanged: alignment is by column, not by text)
    const chords = b.chords.map(c => ({ col: c.col, name: transposeChord(c.name, currentSemis, currentFlats, currentLetters) }));

    if (b.text === '') {
      // Chords only: an instrumental row. It counts as one "word" so the pointer can pass through it.
      const row = el('div', 'row instr' + (b.instrumental ? ' instrumental' : ''));
      const wrapped = wrapChords(placeChords(chords, 0, Infinity), maxCols);
      for (const c of wrapped.fit) row.appendChild(chordEl(c));
      if (b.instrumental) row.appendChild(el('span', 'instr-label', '[Instrumental]'));
      row.dataset.i = wordCount;
      rowEls.push({ el: row, firstWord: wordCount, lastWord: wordCount, line: lineWords.length });
      lineChords.push({ n: chordCount(b.chords), lyric: false });
      wordLine.push(lineWords.length); lineWords.push(1);
      wordTexts.push(b.instrumental ? '[Instrumental]' : '');
      wordCount++;
      container.appendChild(row);
      addChordRows(container, wrapped.more);
      continue;
    }

    // Chords that sit past the end of the lyric text belong to the last row
    const rows = fitTrailingChords(wrapLine(b.text, maxCols), b.text, chords, maxCols);
    const lineIdx = lineWords.length; lineWords.push(0);
    lineChords.push({ n: chordCount(b.chords), lyric: !isDirection(b.text) });
    for (let r = 0; r < rows.length; r++) {
      const { start } = rows[r];
      const end = (r === rows.length - 1) ? Infinity : rows[r].end;
      const row = el('div', 'row' + (chords.length ? '' : ' no-chords'));
      const rangeStart = (r === 0) ? 0 : rows[r - 1].end;   // chords typed over the wrap space move down too
      const wrapped = wrapChords(placeChords(chords, start, end, rangeStart), maxCols);
      for (const c of wrapped.fit) row.appendChild(chordEl(c));

      // Lyric text: each word in its own span. A word too long for one row is broken across rows; its
      // pieces stay one word (one pointer stop, one timing slot), so the count matches the timing file.
      const segment = b.text.slice(start, rows[r].end);
      const continues = r > 0 && start === rows[r - 1].end && start > 0 && /\S/.test(b.text[start - 1]);
      const firstWord = continues ? wordCount - 1 : wordCount;
      const re = /(\S+)|(\s+)/g;
      let m;
      while ((m = re.exec(segment)) !== null) {
        if (m[1] && continues && m.index === 0) {
          const w = el('span', 'w', m[1]);
          w.dataset.i = wordCount - 1;
          row.appendChild(w);
        } else if (m[1]) {
          const w = el('span', 'w', m[1]);
          w.dataset.i = wordCount++;
          wordLine.push(lineIdx); lineWords[lineIdx]++;
          const abs = start + m.index;
          const sp = b.text.slice(abs).search(/\s/);
          wordTexts.push(sp < 0 ? b.text.slice(abs) : b.text.slice(abs, abs + sp));   // the whole word
          row.appendChild(w);
        } else {
          row.appendChild(document.createTextNode(m[2]));
        }
      }
      rowEls.push({ el: row, firstWord, lastWord: Math.max(firstWord, wordCount - 1), line: lineIdx });
      container.appendChild(row);
      addChordRows(container, wrapped.more);
    }
  }
  if (!FOLLOW) { container.appendChild(upNextEl()); drawUpNext(); }   // after the scroll rows: not part of the song
  computeLeadIn();
  checkTiming();
  buildScrollMap();
}

// Lines on screen that aren't sung: "(piano)", "(piano + fiddle)", "Interlude:"
// 'Interlude:' or 'Verse 1:' is a direction; a lyric that happens to end in a colon ('...harps of gold:') is not, so at most two words
function isDirection(text) { const t = text.trim(); return /^\(.*\)$/.test(t) || /^[A-Za-z]\w*( \w+)?:$/.test(t); }
// Chords on a line, with repeated groups counted in full: "D (Gm A) x3 D7" is 8 chords.
function chordCount(chords) {
  let n = 0, group = 0, open = false;
  for (const c of chords) {
    const t = c.name, rep = t.match(REPEAT_RE);
    if (rep) { n += group * (Number(rep[1]) - 1); group = 0; continue; }
    if (t.startsWith('(')) { open = true; group = 0; }
    if (t !== '|' && chordCore(t) !== '') { n++; if (open) group++; }
    if (t.endsWith(')')) open = false;
  }
  return n;
}

/* Lead-in: instrumental / chords-only lines (and "(piano)"-style lines) before the first lyric are an intro.
   Each lasts as long as the opening lyric lines take to play the same chords: intro "G C" / "D G" over a
   verse that starts "G C" / "D G" — the first intro line lasts as long as the first lyric line, and so on.
   This is for Even pacing; timed songs get it baked into the timing file by lyric-alignment-builder,
   which uses the same rule. */
function chordTime(p, lines) {          // seconds into `lines` [{n chords, dur}] at which chord number p starts
  let t = 0, seen = 0;
  for (const L of lines) {
    if (!L.n) { t += L.dur; continue; }  // a line with no chord change: the chord carries on
    if (p <= seen + L.n) return t + L.dur * (p - seen) / L.n;
    seen += L.n; t += L.dur;
  }
  return t + (p - seen) * (seen ? t / seen : secondsPerLine() / 2);   // ran out of verse: keep the same pace
}
function computeLeadIn() {
  leadSecs = {};
  const intro = [];                                   // leading non-lyric lines: [{words, n}]
  let li = 0;
  for (; li < lineChords.length && !lineChords[li].lyric; li++) {
    const words = [];
    wordLine.forEach((l, w) => { if (l === li) words.push(w); });
    if (words.length) intro.push({ words, n: lineChords[li].n });
  }
  const verse = lineChords.slice(li).map(L => ({ n: L.n, dur: secondsPerLine() }));
  let pos = 0;
  for (const r of intro) {
    const secs = chordTime(pos + r.n, verse) - chordTime(pos, verse);
    pos += r.n;
    if (secs > 0) for (const w of r.words) leadSecs[w] = secs / r.words.length;
  }
}

function el(tag, cls, text) {
  const e = document.createElement(tag);
  e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}
function chordEl(c) {
  const e = el('span', 'chord', c.name);
  e.style.left = `${c.left}ch`;   // columns from the row's own left edge (the 10px song padding is already outside the row)
  return e;
}

/* =====================================================================
   3. THE PROGRESS POINTER
   One number, `progress`, says how many words have been sung (it can be
   fractional: 12.4 means word 12 is being sung and is 40% through).
   Everything that moves through the song — taps, the speed slider, the
   lyric drag — changes this number and calls setProgress().
   ===================================================================== */

let progress = 0;

function rowAt(wordIndex) {
  const i = Math.max(0, Math.min(wordIndex, wordCount - 1));
  return rowEls.find(r => i >= r.firstWord && i <= r.lastWord) || rowEls[rowEls.length - 1];
}
function setProgress(p) {
  progress = Math.max(0, Math.min(wordCount, p));
}

/* Smooth scroll. Each typed line passes the middle of the screen halfway through the time it is sung;
   between those moments the text moves at a steady speed (so it never stops and jumps). What is drawn
   then eases towards that position with a quarter-second lag, which rounds off the changes of speed
   from one line to the next. A finger on the text (or a flick coasting) moves it directly. */
let scrollMap = null;      // {cum: seconds at 1× before each word, anchors: [{t, y}] one per typed line}
let shownY = null;         // the y currently drawn (song coordinates at the focus point)
const SMOOTH = 0.25;       // seconds; bigger = lazier, smoother scroll

function buildScrollMap() {
  const cum = [0];
  for (let i = 0; i < wordCount; i++) cum.push(cum[i] + secondsPerWordAt(i));
  const anchors = [];
  let cur = null;
  for (const r of rowEls) {
    if (!cur || cur.line !== r.line) { cur = { line: r.line, first: r.firstWord, last: r.lastWord, top: r.el.offsetTop, bottom: 0 }; anchors.push(cur); }
    cur.last = r.lastWord;
    cur.bottom = r.el.offsetTop + r.el.offsetHeight;
  }
  scrollMap = { cum, anchors: anchors.map(L => ({ t: (cum[L.first] + cum[L.last + 1]) / 2, y: (L.top + L.bottom) / 2 })) };
  shownY = null;            // re-laid out: jump straight to the right place
}
function songTime(p) {      // seconds into the song (at 1×) at progress p
  const c = scrollMap.cum, i = Math.max(0, Math.min(Math.floor(p), wordCount - 1));
  return c[i] + (p - i) * (c[i + 1] - c[i]);
}
function progressAtTime(t) {
  const c = scrollMap.cum;
  if (t <= 0) return 0;
  if (t >= c[wordCount]) return wordCount;
  let lo = 0, hi = wordCount;
  while (hi - lo > 1) { const m = (lo + hi) >> 1; if (c[m] <= t) lo = m; else hi = m; }
  return lo + (t - c[lo]) / ((c[lo + 1] - c[lo]) || 1);
}
// Piecewise-linear through the anchors, extended past the ends with the first / last segment's slope
function interp(x, xs, ys) {
  const n = xs.length;
  if (n === 1) return ys[0];
  let k = 0;
  while (k < n - 2 && x > xs[k + 1]) k++;
  const dx = xs[k + 1] - xs[k];
  return dx ? ys[k] + (x - xs[k]) * (ys[k + 1] - ys[k]) / dx : ys[k + 1];
}
function yOfProgress(p) {
  if (!scrollMap || !scrollMap.anchors.length) return 0;
  const a = scrollMap.anchors;
  return interp(songTime(p), a.map(x => x.t), a.map(x => x.y));
}
function progressOfY(y) {
  if (!scrollMap || !scrollMap.anchors.length) return 0;
  const a = scrollMap.anchors;
  return Math.max(0, Math.min(wordCount, progressAtTime(interp(y, a.map(x => x.y), a.map(x => x.t)))));
}
function drawScroll(dt) {
  if (!rowEls.length || !scrollMap) return;
  const target = yOfProgress(progress);
  const direct = dragging || Math.abs(flingVelocity) > 5;
  if (shownY === null || direct) shownY = target;
  else shownY += (target - shownY) * (1 - Math.exp(-dt / SMOOTH));
  const vp = document.getElementById('viewport'), el = document.getElementById('song');
  const vh = vp.clientHeight;
  let top = vh * 0.5 - shownY;
  if (pageFit) top = 8;
  else {
    // Past the last line: when what's below it (Up Next) doesn't fit in the lower half of the screen,
    // the last stretch of the song also slides up, so at the end everything down to Up Next is on screen.
    const endY = yOfProgress(wordCount);
    const extra = el.offsetHeight + 8 - endY - vh * 0.5;
    if (extra > 0) {
      const ramp = vh * 0.4;
      top -= extra * Math.min(1, Math.max(0, (shownY - (endY - ramp)) / ramp));
    }
  }
  el.style.transform = `translateY(${top}px)`;
}

function nextLine() {
  const row = rowAt(Math.floor(progress));
  const idx = rowEls.indexOf(row);
  setProgress(idx < rowEls.length - 1 ? rowEls[idx + 1].firstWord : wordCount);
}
function prevLine() {
  const row = rowAt(Math.floor(progress));
  const idx = rowEls.indexOf(row);
  if (progress > row.firstWord + 0.01) setProgress(row.firstWord);
  else if (idx > 0) setProgress(rowEls[idx - 1].firstWord);
}

/* =====================================================================
   3b. MOTION — one loop moves the pointer
   Pacing, two kinds:
   - Timed: songs/<song>.timing.json (made by lyric-alignment-builder from
     a recording) gives every word its start time, so each word lasts as
     long as it did when sung; 1× = the recording's pace.
   - Even: no timing file (or one that no longer matches the lyrics): the
     song file's `speed` is seconds per typed line at 1×, shared equally
     among that line's words.
   The slider multiplies either one.
   Dragging the lyrics or the bar overrides everything while the finger
   is down; a flick on the lyrics coasts to a stop.
   ===================================================================== */

const DEFAULT_SPEED = 0.9;         // every song starts at 0.9× (the recordings run a little fast)
let speedMultiplier = DEFAULT_SPEED; // 0 … 2, the slider position
let playing = false;               // the play/pause button; the page loads paused at 1×
let lastTick = null;
let dragging = false;              // finger on the bar or the lyrics
let flingVelocity = 0;             // px/s of a lyric flick still coasting

function secondsPerLine() {
  const v = Number(currentSong && currentSong.meta.speed);
  return v > 0 ? v : 6;
}
function secondsPerWordAt(p) {
  const i = Math.max(0, Math.min(Math.floor(p), wordCount - 1));
  if (timing) {
    const s = timing.slots;
    const end = i + 1 < s.length ? s[i + 1].t : Math.max(s[i].e || 0, s[i].t + 1);
    return Math.max(0.05, end - s[i].t);
  }
  if (leadSecs[i]) return leadSecs[i];
  return secondsPerLine() / (lineWords[wordLine[i]] || 1);
}

// The timing file for the open song, used only if it matches what is on screen word for word.
let timingFile = null;   // as loaded (null: none)
let timing = null;       // timingFile when it matches the rendered words, else null
let timingUsable = false; // a timing file exists and matches the lyrics
let preferEven = false;    // you tapped the badge to switch this song to Even (remembered per song)
function checkTiming() {
  const s = timingFile && timingFile.slots;
  timingUsable = Array.isArray(s) && s.length === wordCount && s.every((x, i) => (x.w || '') === wordTexts[i]);
  timing = timingUsable && !preferEven ? timingFile : null;
  const badge = document.getElementById('pace');
  badge.textContent = timing ? 'Timed' : 'Even';
  badge.classList.toggle('timed', !!timing);
  badge.classList.toggle('can-time', timingUsable && !timing);      // Even by choice: tap to go back to Timed
  badge.classList.toggle('stale', !timingUsable && !!timingFile);
  badge.disabled = !timingUsable;
  badge.title = timing ? 'Paced by the recorded timing (1× = as recorded). Tap for even pacing.'
    : timingUsable ? 'Even pacing by choice. Tap to use the recorded timing.'
    : timingFile ? 'Timing file is out of date for these lyrics — using even pacing' : 'Even pacing (no timing file)';
}
// Tap the badge: switch between Timed and Even (only when the song has usable timing). The text keeps its place.
function togglePace() {
  if (!timingUsable) return;
  preferEven = !preferEven;
  try { localStorage.setItem('pace:' + currentSong.file, preferEven ? 'even' : 'timed'); } catch (e) {}
  const y = shownY;
  checkTiming();
  buildScrollMap();
  shownY = y;            // ease from where the text is now instead of jumping
}
async function loadTiming(filename) {
  try {
    const res = await fetch('songs/' + filename.replace(/\.txt$/, '.timing.json'), { cache: 'no-cache' });
    return res.ok ? await res.json() : null;
  } catch (e) { return null; }
}

function tick(now) {
  if (lastTick !== null) {
    const dt = Math.min(0.1, (now - lastTick) / 1000);
    if (!dragging && Math.abs(flingVelocity) > 5) {
      // Coasting after a flick: content keeps moving the way the finger went, slowing down
      setProgress(progressOfY(yOfProgress(progress) - flingVelocity * dt));
      flingVelocity *= Math.pow(0.08, dt);           // ~ gone after a second
      if (progress <= 0 || progress >= wordCount) flingVelocity = 0;
    } else if (!dragging && playing && progress < wordCount) {
      setProgress(progress + dt * speedMultiplier / secondsPerWordAt(progress));
      if (progress >= wordCount) setPlaying(false);
    }
    drawScroll(dt);
    sendState(false);
  }
  lastTick = now;
  requestAnimationFrame(tick);
}

const SPEED_STEP = 0.1;             // one pedal press
function nudgeSpeed(delta) {
  setSpeed(speedMultiplier + delta);
  flashRate();
}
function flashRate() {               // brief highlight so a pedal press is visibly acknowledged
  const v = document.getElementById('speed-value');
  v.classList.add('flash');
  setTimeout(() => v.classList.remove('flash'), 400);
}
function setSpeed(mult) {
  speedMultiplier = Math.max(0, Math.min(2, mult));
  showRate(speedMultiplier);
}
function showRate(r) {
  const slider = document.getElementById('speed');
  if (Number(slider.value) !== r) slider.value = r;
  document.getElementById('speed-value').textContent = r === 0 ? '0' : r.toFixed(2).replace(/\.?0+$/, '') + '×';
}
function setPlaying(on) {
  playing = on;
  flingVelocity = 0;
  if (playing && progress >= wordCount) setProgress(0);   // play at the end starts over
  const b = document.getElementById('play');
  b.textContent = playing ? '❚❚' : '▶';
  b.classList.toggle('paused', !playing);
}
function togglePause() { setPlaying(!playing); }

// Dragging the lyrics: the text follows the finger; a flick coasts.
function setupLyricDrag() {
  const vp = document.getElementById('viewport');
  let active = false, startY = 0, startSongY = 0, moved = false;
  let samples = [];                                   // recent [time, y] for the flick velocity
  vp.addEventListener('pointerdown', ev => {
    if (ev.target.closest('#sidebar, #up-next')) return;
    active = true; moved = false; dragging = true; flingVelocity = 0;
    startY = ev.clientY; startSongY = shownY !== null ? shownY : yOfProgress(progress);   // grab the text where it is drawn
    samples = [[ev.timeStamp, ev.clientY]];
    vp.setPointerCapture(ev.pointerId);
  });
  vp.addEventListener('pointermove', ev => {
    if (!active) return;
    const d = ev.clientY - startY;
    if (Math.abs(d) > 12) moved = true;                   // a fingertip wobbles; under 12px is still a tap
    if (moved) setProgress(progressOfY(startSongY - d));   // finger down → text down → earlier words
    samples.push([ev.timeStamp, ev.clientY]);
    while (samples.length > 2 && ev.timeStamp - samples[0][0] > 120) samples.shift();
  });
  const release = ev => {
    if (!active) return;
    active = false; dragging = false;
    if (!moved) return;                                   // a plain tap does nothing
    const [t0, y0] = samples[0], [t1, y1] = samples[samples.length - 1];
    if (t1 > t0) flingVelocity = (y1 - y0) / ((t1 - t0) / 1000);   // px/s, sign = finger direction
    if (Math.abs(flingVelocity) < 300) flingVelocity = 0;
  };
  vp.addEventListener('pointerup', release);
  vp.addEventListener('pointercancel', () => { active = false; dragging = false; });
}

/* =====================================================================
   4. SCREEN WAKE LOCK — keep the phone awake while a song is open.
   Only works on HTTPS (so on GitHub Pages, not on file:// or http://).
   ===================================================================== */

let wakeLock = null;
async function keepAwake() {
  if (!('wakeLock' in navigator)) return;
  try { wakeLock = await navigator.wakeLock.request('screen'); } catch (e) { /* denied or unsupported: ignore */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') keepAwake();
});

/* =====================================================================
   5. FONT SIZE (remembered on this device)
   ===================================================================== */

function getFontSize() {
  try { return Number(localStorage.getItem('fontSize')) || 22; } catch (e) { return 22; }
}
function setFontSize(px) {
  px = Math.max(14, Math.min(40, px));
  document.documentElement.style.setProperty('--font-size', px + 'px');
  try { localStorage.setItem('fontSize', px); } catch (e) {}
  if (currentSong) { renderSong(currentSong); setProgress(progress); }
}

/* =====================================================================
   5b. KEY AND CAPO
   Key: the key the song SOUNDS in, with the melody range you'd sing in it
   — the same for everyone, whatever they play. Capo: none, or 1–8; the
   chords drop by that many semitones so a guitarist reads the shapes to
   play with the capo on. The * marks the capo needing the fewest chords
   outside the basic open ones (ties go to the lower capo).
   In the song file, `key:` is the key the chords are written in and
   `capo:` the capo they're written for (so the song sounds in key + capo,
   and that capo is the starting choice); `low:`/`high:` are sounding pitches.
   Both choices are remembered per song on this device.
   ===================================================================== */

const BASIC_CHORDS = new Set(['C', 'G', 'D', 'F', 'A', 'E', 'Fm', 'Em', 'Am', 'Dm']);
const MAX_CAPO = 8;

function writtenCapo(song) { const c = parseInt(song.meta.capo, 10); return c >= 0 && c <= 11 ? c : 0; }
function soundingHome(song) {          // the key the song sounds in as written (key + capo)
  return KEYS[(noteToIndex(keyRoot(song.meta.key)) + writtenCapo(song)) % 12];
}
// Semitones to shift the written chords for sounding key k and capo c
function chordShift(song, k, c) { return writtenCapo(song) + semitonesBetween(soundingHome(song), k) - c; }
// Letter names from the written key's tonic to the shapes' key: G → D is 3 (G A B C D), G → F# is 6
function letterShift(song, k, c) { return (LETTERS.indexOf(shapeKey(song, k, c)[0]) - LETTERS.indexOf(keyRoot(song.meta.key)[0]) + 7) % 7; }
function shapeKey(song, k, c) { return KEYS[(noteToIndex(k) - c + 12) % 12]; }   // the key the shapes are in

// "Am7" → "Am", "D7" → "D", "G/B" → "G", "Dsus4" → "D": the root, and m if minor
function basicForm(name) {
  const m = name.match(/^([A-G][#b]?)(m(?!aj))?/);
  return m ? m[1] + (m[2] ? 'm' : '') : null;
}
function hardChordCount(song, k, c) {  // distinct chords outside BASIC_CHORDS at this key and capo
  const shift = chordShift(song, k, c), flats = FLAT_KEYS.has(shapeKey(song, k, c));
  const hard = new Set();
  for (const b of song.blocks) for (const ch of (b.chords || [])) {
    const f = basicForm(chordCore(transposeChord(ch.name, shift, flats, letterShift(song, k, c))));
    if (f && !BASIC_CHORDS.has(f)) hard.add(f);
  }
  return hard.size;
}
function recommendedCapo(song, k) {
  let best = 0, bestN = Infinity;
  for (let c = 0; c <= MAX_CAPO; c++) {
    const n = hardChordCount(song, k, c);
    if (n < bestN) { best = c; bestN = n; }           // strictly fewer: ties keep the lower capo
  }
  return best;
}

function buildKeyDropdown(song) {
  const sel = document.getElementById('key');
  sel.innerHTML = '';
  const home = soundingHome(song);
  for (const k of KEYS) {
    const opt = document.createElement('option');
    opt.value = k;
    const range = rangeText(song.meta, semitonesBetween(home, k), FLAT_KEYS.has(k));
    opt.textContent = k + (range ? ' (' + range + ')' : '');
    sel.appendChild(opt);
  }
  // Where the song starts: start-key/start-capo from the file (set to suit the singer's range), else as written.
  // A key or capo picked on this phone is remembered, until the file's starting point changes.
  const startKey = keyRoot(song.meta['start-key'] || '');
  const sk = song.meta['start-key'] && KEYS.includes(startKey) ? startKey : home;
  const sc = song.meta['start-capo'] !== undefined && song.meta['start-capo'] !== '' ? Number(song.meta['start-capo']) || 0 : writtenCapo(song);
  const base = sk + '/' + sc;
  let chosen = null, capo = null, savedBase = null;
  try {
    savedBase = localStorage.getItem('keyBase:' + song.file);
    chosen = localStorage.getItem('soundKey:' + song.file);
    capo = localStorage.getItem('capo:' + song.file);
  } catch (e) {}
  if (savedBase !== base) { chosen = null; capo = null; }
  sel.value = KEYS.includes(chosen) ? chosen : sk;
  capo = capo === null ? sc : Number(capo);
  buildCapoDropdown(song, Math.min(MAX_CAPO, Math.max(0, capo || 0)));
  applyKey();
}

function buildCapoDropdown(song, selected) {
  const sel = document.getElementById('capo');
  const rec = recommendedCapo(song, document.getElementById('key').value);
  sel.innerHTML = '';
  for (let c = 0; c <= MAX_CAPO; c++) {
    const opt = document.createElement('option');
    opt.value = c;
    opt.textContent = (c ? 'Capo ' + c : 'No capo') + (c === rec ? '*' : '');
    sel.appendChild(opt);
  }
  sel.value = String(selected);
}

function applyKey() {
  const k = document.getElementById('key').value;
  const capoSel = document.getElementById('capo');
  buildCapoDropdown(currentSong, Number(capoSel.value) || 0);   // the * may move with the key
  const c = Number(capoSel.value) || 0;
  currentSemis = chordShift(currentSong, k, c);
  currentFlats = FLAT_KEYS.has(shapeKey(currentSong, k, c));
  currentLetters = letterShift(currentSong, k, c);
  try {
    const m = currentSong.meta, sk = m['start-key'] && KEYS.includes(keyRoot(m['start-key'])) ? keyRoot(m['start-key']) : soundingHome(currentSong);
    const sc = m['start-capo'] !== undefined && m['start-capo'] !== '' ? Number(m['start-capo']) || 0 : writtenCapo(currentSong);
    localStorage.setItem('keyBase:' + currentSong.file, sk + '/' + sc);
    localStorage.setItem('soundKey:' + currentSong.file, k);
    localStorage.setItem('capo:' + currentSong.file, String(c));
  } catch (e) {}
  renderSong(currentSong);
  setProgress(progress);
}

/* =====================================================================
   5c. SONG PICKER
   The library is songs/index.json (a list of filenames, regenerated by
   publish.sh). Each file's front matter is read once at start-up so the
   list can show title, artist and tags.
   ===================================================================== */

let library = [];        // [{file, title, artist, tags:[...]}], sorted by title
let currentTag = 'all';

async function loadLibrary() {
  let files = [];
  try { files = await (await fetch('songs/index.json', { cache: 'no-cache' })).json(); } catch (e) { return; }
  const entries = await Promise.all(files.map(async file => {
    try {
      const text = await (await fetch('songs/' + file, { cache: 'no-cache' })).text();
      const { meta } = parseSong(text);
      return { file, title: meta.title || file, artist: meta.artist || '', tags: meta.tags };
    } catch (e) { return null; }
  }));
  library = entries.filter(Boolean).sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
  buildFilters();
  renderSongList();
  drawUpNext();
}

function buildFilters() {
  const tags = [...new Set(library.flatMap(s => s.tags))].sort();
  const box = document.getElementById('filters');
  box.innerHTML = '';
  for (const tag of ['all', ...tags]) {
    const label = el('label', tag === currentTag ? 'on' : '');
    const input = document.createElement('input');
    input.type = 'radio'; input.name = 'tag'; input.value = tag; input.checked = tag === currentTag;
    label.appendChild(input);
    label.appendChild(document.createTextNode(tag === 'all' ? 'All' : tag[0].toUpperCase() + tag.slice(1)));
    input.addEventListener('change', () => {
      currentTag = tag;
      box.querySelectorAll('label').forEach(l => l.classList.toggle('on', l.contains(input)));
      renderSongList();
    });
    box.appendChild(label);
  }
}

function renderSongList() {
  const q = document.getElementById('search').value.trim().toLowerCase();
  const list = document.getElementById('songlist');
  list.innerHTML = '';
  const shown = library.filter(s =>
    (currentTag === 'all' || s.tags.includes(currentTag)) &&
    (!q || s.title.toLowerCase().includes(q) || s.artist.toLowerCase().includes(q)));
  if (!shown.length) { list.appendChild(el('li', 'empty', 'No songs match.')); return; }
  for (const s of shown) {
    const li = el('li', '', s.title);
    li.appendChild(el('span', 'artist', s.artist));
    // Keep the picker up until the new song is drawn, so the old song never flashes in between
    li.addEventListener('click', async () => {
      li.classList.add('loading');
      try { await loadSong(s.file); } catch (e) { li.classList.remove('loading'); return; }
      if (currentSong && currentSong.file === s.file) closePicker();
      li.classList.remove('loading');
    });
    list.appendChild(li);
  }
}

function openPicker() {
  setPlaying(false);
  document.getElementById('picker').hidden = false;
  renderSongList();
}
function closePicker() { document.getElementById('picker').hidden = true; }

// Which publish this is: publish.sh stamps ?v=<unix time> on app.js. Shown at the bottom of the song picker,
// so after publishing you can see whether the phone has picked up the new version.
function showVersion() {
  const m = /[?&]v=(\d+)/.exec((document.querySelector('script[src*="app.js"]') || {}).src || '');
  const when = m ? new Date(Number(m[1]) * 1000) : null;
  document.getElementById('version').textContent = when
    ? 'Version published ' + when.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
    : 'Version: unpublished copy';
}

function setupPicker() {
  showVersion();
  document.getElementById('open-picker').addEventListener('click', openPicker);
  document.getElementById('close-picker').addEventListener('click', closePicker);
  document.getElementById('search').addEventListener('input', renderSongList);
}

/* =====================================================================
   5d. PASSWORD GATE
   The password's SHA-256 hash lives in config.js (set-password.sh writes
   it). A correct entry is remembered on this device until the password
   changes. This keeps casual visitors out; it is not strong protection,
   since the song files themselves are still on the public site.
   ===================================================================== */

async function sha256(text) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(buf)].map(b => b.toString(16).padStart(2, '0')).join('');
}

function unlock() {
  return new Promise(resolve => {
    const hash = (typeof PASSWORD_HASH === 'string') ? PASSWORD_HASH : '';
    let saved = null;
    try { saved = localStorage.getItem('unlocked'); } catch (e) {}
    if (!hash || saved === hash) { resolve(); return; }
    const gate = document.getElementById('gate');
    const input = document.getElementById('password');
    const msg = document.getElementById('gate-msg');
    gate.hidden = false;
    setTimeout(() => input.focus(), 100);
    const attempt = async () => {
      if (await sha256(input.value) === hash) {
        try { localStorage.setItem('unlocked', hash); } catch (e) {}
        gate.hidden = true;
        resolve();
      } else {
        msg.textContent = 'Nope.';
        input.select();
      }
    };
    document.getElementById('gate-go').addEventListener('click', attempt);
    input.addEventListener('keydown', ev => { if (ev.key === 'Enter') attempt(); });
  });
}

/* =====================================================================
   6. START-UP: load the song, wire up taps and keys
   ===================================================================== */

let currentSong = null;

let loadToken = 0;       // a tap on another song while one is loading wins; the older load is dropped

async function loadSong(filename) {
  const token = ++loadToken;
  // Fetch the song and its timing together, and swap nothing on screen until both are in
  const [res, newTiming] = await Promise.all([
    fetch('songs/' + filename, { cache: 'no-cache' }),
    loadTiming(filename),
  ]);
  if (!res.ok) throw new Error('Could not load ' + filename);
  const text = await res.text();
  if (token !== loadToken) return;
  currentSong = parseSong(text);
  currentSong.file = filename;
  timingFile = newTiming;
  try { preferEven = localStorage.getItem('pace:' + filename) === 'even'; } catch (e) { preferEven = false; }
  progress = 0;
  flingVelocity = 0;
  setSpeed(DEFAULT_SPEED);
  setPlaying(false);
  upNextPick = null; upNextSkipped = [];
  try { localStorage.setItem('lastSong', filename); } catch (e) {}
  document.getElementById('title').textContent = currentSong.meta.title || filename;
  document.getElementById('artist').textContent =
    currentSong.meta.artist || '';
  document.title = currentSong.meta.title || 'Singalong';
  buildKeyDropdown(currentSong);   // also renders the song and resets the pointer
  keepAwake();
}


/* =====================================================================
   7. SHARE / FOLLOW
   The leader taps Share: a QR code for ?follow=<code> appears. Phones that open it are followers:
   lyrics and chords only, no controls, no password. The leader's phone sends its state (song, key,
   capo, Timed/Even, speed, playing, word position) a few times a second over a Supabase realtime
   broadcast channel (the same project and public key as the classes site; nothing is stored).
   Followers have the same song and timing files, so they scroll on their own and only correct
   towards the leader's position. Sync is by word, so each phone can use its own text size.
   Add &local to both addresses to test on one computer without Supabase (BroadcastChannel).
   ===================================================================== */

const SUPABASE_URL = 'https://rdbacwwbeyeqdkswwvjt.supabase.co';
const SUPABASE_KEY = 'sb_publishable_IQNxMMynit0aWtOS3tjiRQ_h5sNo159';
const SUPABASE_JS = 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.117.2/dist/umd/supabase.js';
const QR_JS = 'https://cdn.jsdelivr.net/npm/qrcode-generator@1.4.4/qrcode.js';
const PAGE_PARAMS = new URLSearchParams(location.search);
const FOLLOW = PAGE_PARAMS.get('follow');            // a follower's room code, or null on the leader's phone
const LOCAL_SYNC = PAGE_PARAMS.has('local');

let room = null;            // {send, close} while sharing (leader) or following
let shareCode = null;
let followers = 0;

function loadScript(src) {
  return new Promise((resolve, reject) => {
    const sc = document.createElement('script');
    sc.src = src; sc.onload = resolve; sc.onerror = () => reject(new Error('Could not load ' + src));
    document.head.appendChild(sc);
  });
}

// One channel per code. onMessage(msg); onPeers(number of other phones); onStatus('live'|'lost')
async function openRoom(code, role, onMessage, onPeers, onStatus) {
  const me = Math.random().toString(36).slice(2);
  if (LOCAL_SYNC) {
    const bc = new BroadcastChannel('singalong-' + code);
    bc.onmessage = e => onMessage(e.data);
    onStatus('live');
    return { send: m => bc.postMessage(m), close: () => bc.close() };
  }
  if (!window.supabase) await loadScript(SUPABASE_JS);
  const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, { realtime: { params: { eventsPerSecond: 20 } } });
  const ch = client.channel('singalong-' + code, { config: { broadcast: { self: false, ack: false }, presence: { key: me } } });
  ch.on('broadcast', { event: 'msg' }, ({ payload }) => onMessage(payload));
  ch.on('presence', { event: 'sync' }, () => {
    const st = ch.presenceState();
    onPeers(Object.keys(st).filter(k => k !== me && st[k][0] && st[k][0].role !== role).length);
  });
  return new Promise((resolve, reject) => {
    ch.subscribe(async status => {
      if (status === 'SUBSCRIBED') {
        await ch.track({ role });
        onStatus('live');
        resolve({ send: m => ch.send({ type: 'broadcast', event: 'msg', payload: m }),
                  close: async () => { try { await ch.untrack(); await client.removeChannel(ch); } catch (e) {} } });
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
        onStatus('lost');
        reject(new Error('Could not connect (' + status + ')'));
      }
    });
  });
}

// ---------- Leader ----------
function followUrl() {
  return location.origin + location.pathname + '?follow=' + (FOLLOW || shareCode) + (LOCAL_SYNC ? '&local' : '');
}
function leaderState() {
  return { song: currentSong ? currentSong.file : null, key: document.getElementById('key').value,
           capo: Number(document.getElementById('capo').value) || 0, even: preferEven, speed: speedMultiplier,
           playing, p: progress, at: Date.now(), requests };
}
let lastSent = 0, lastSig = '', lastSentP = 0;
function sendState(force) {            // called every frame by tick(); sends only when it should
  if (!room || FOLLOW || !currentSong) return;
  const st = leaderState();
  const sig = [st.song, st.key, st.capo, st.even, st.speed, st.playing, JSON.stringify(requests)].join('|');
  const now = performance.now();
  const moved = Math.abs(st.p - lastSentP) > 0.05;
  if (force || sig !== lastSig || (moved && now - lastSent > (playing ? 250 : 120)) || now - lastSent > 2000) {
    room.send(st); lastSent = now; lastSig = sig; lastSentP = st.p;
  }
}
function updateShareButton() {
  const b = document.getElementById('share');
  b.textContent = room ? (followers ? 'Sharing · ' + followers : 'Sharing') : 'Share';
  b.classList.toggle('on', !!room);
  updateRequestButton();
  document.getElementById('share-count').textContent = room
    ? (followers === 1 ? '1 phone following' : followers + ' phones following') : 'Connecting…';
}
// The QR code and link for the room, plus "Send link" (the phone's share sheet: Messages, a group chat…)
async function drawShare() {
  const url = followUrl();
  document.getElementById('share-link').textContent = url.replace(/^https?:\/\//, '');
  document.getElementById('share-send').hidden = !navigator.share;
  try {
    if (!window.qrcode) await loadScript(QR_JS);
    const qr = window.qrcode(0, 'M');
    qr.addData(url); qr.make();
    document.getElementById('qr').innerHTML = qr.createSvgTag({ cellSize: 8, margin: 2, scalable: true });
  } catch (e) { document.getElementById('qr').textContent = 'QR code unavailable offline — use the link'; }
}
function sendLink() {
  navigator.share({ title: 'Sing along', text: 'Follow along with the lyrics and chords:', url: followUrl() }).catch(() => {});
}
// A follower can pass the same code on: anyone who scans it follows the leader too. No pause, no Stop.
function showFollowerShare() {
  document.getElementById('share-panel').hidden = false;
  document.getElementById('share-stop').hidden = true;
  document.getElementById('share-count').textContent = 'Anyone who scans this follows along too';
  drawShare();
}
async function showSharePanel() {
  document.getElementById('share-panel').hidden = false;
  document.getElementById('share-stop').hidden = false;
  setPlaying(false);
  if (!room) {
    try { shareCode = sessionStorage.getItem('shareCode'); } catch (e) {}
    if (!shareCode) {
      shareCode = Array.from({ length: 5 }, () => 'abcdefghjkmnpqrstuvwxyz23456789'[Math.floor(Math.random() * 31)]).join('');
      try { sessionStorage.setItem('shareCode', shareCode); } catch (e) {}
    }
    updateShareButton();
    try {
      room = await openRoom(shareCode, 'leader',
        m => { if (m && m.hello) sendState(true); else if (m && m.req) onRequestMessage(m); },
        n => { followers = n; updateShareButton(); },
        st => { if (st === 'lost') document.getElementById('share-count').textContent = 'Connection lost — tap Stop and Share again'; });
    } catch (e) {
      document.getElementById('share-count').textContent = 'Could not connect: ' + e.message;
      room = null; return;
    }
    updateShareButton();
    sendState(true);
  }
  drawShare();
}
async function stopSharing() {
  if (room) { try { room.send({ bye: true }); } catch (e) {} await room.close(); }
  room = null; followers = 0; shareCode = null;
  try { sessionStorage.removeItem('shareCode'); } catch (e) {}
  setRequests([]);
  updateShareButton();
  document.getElementById('share-panel').hidden = true;
}


/* ---------- Requests ----------
   Followers tap Request: the songs in REQUEST_GROUPS, and the list of requests so far. Tapping a song asks the
   leader to add it; ✕ takes back your own (each phone has its own id, kept on that phone). The leader's
   phone keeps the list and sends it with its state, so everyone sees the same list. The leader taps
   Requests to see it: tapping one plays it (and takes it off the list); ✕ drops one. */
const REQUEST_GROUPS = [['xmas', 'Christmas'], ['kids', 'Kids'], ['americana', 'Americana']];   // [tag, heading]: only these songs can be requested
let requests = [];                          // [{song, title, by}] in the order they were asked for
try { requests = JSON.parse(sessionStorage.getItem('requests') || '[]'); } catch (e) { requests = []; }
const MY_ID = (() => {                      // this phone, so a follower can ✕ only their own requests
  let id = null;
  try { id = localStorage.getItem('phoneId'); } catch (e) {}
  if (!id) { id = Math.random().toString(36).slice(2, 10); try { localStorage.setItem('phoneId', id); } catch (e) {} }
  return id;
})();

function setRequests(list) {
  requests = list;
  if (!FOLLOW) { try { sessionStorage.setItem('requests', JSON.stringify(list)); } catch (e) {} }
  updateRequestButton();
  if (!document.getElementById('req-panel').hidden) renderRequests();
  drawUpNext();
}
function updateRequestButton() {
  const b = document.getElementById('requests');
  const n = requests.length;
  if (FOLLOW) { b.hidden = false; b.textContent = n ? 'Request · ' + n : 'Request'; }
  else { b.hidden = !room; b.textContent = n ? 'Requests · ' + n : 'Requests'; }
  b.classList.toggle('on', !FOLLOW && n > 0);
}
function titleOf(file) { const s = library.find(x => x.file === file); return s ? s.title : file.replace(/\.txt$/, ''); }

// Leader: a follower asked to add or take back a song
function onRequestMessage(m) {
  if (m.req === 'add' && m.song && !requests.some(r => r.song === m.song))
    setRequests([...requests, { song: m.song, title: titleOf(m.song), by: m.by }]);
  if (m.req === 'remove') setRequests(requests.filter(r => !(r.song === m.song && r.by === m.by)));
  sendState(true);
}
// Leader's own actions
async function playRequest(song) {
  setRequests(requests.filter(r => r.song !== song));
  closeRequests();
  try { await loadSong(song); } catch (e) {}
  sendState(true);
}
function dropRequest(song) { setRequests(requests.filter(r => r.song !== song)); sendState(true); }
// Follower's actions: ask the leader; the list comes back with the leader's next state
function askFor(song) {
  if (!room || requests.some(r => r.song === song)) return;
  room.send({ req: 'add', song, by: MY_ID });
  setRequests([...requests, { song, title: titleOf(song), by: MY_ID, pending: Date.now() }]);   // shown at once
}
// The leader's list, plus this phone's own requests from the last few seconds that it hasn't caught up with
function withPending(list) {
  const mine = requests.filter(r => r.pending && Date.now() - r.pending < 4000 && !list.some(x => x.song === r.song));
  return [...list, ...mine];
}
function takeBack(song) {
  if (!room) return;
  room.send({ req: 'remove', song, by: MY_ID });
  setRequests(requests.filter(r => !(r.song === song && r.by === MY_ID)));
}

function renderRequests() {
  const queue = document.getElementById('req-queue');
  queue.innerHTML = '';
  if (!requests.length) queue.appendChild(el('li', 'empty', FOLLOW ? 'No requests yet. Pick a song below.' : 'No requests yet.'));
  requests.forEach((r, i) => {
    const li = el('li', 'req' + (r.song === (currentSong && currentSong.file) ? ' now' : ''));
    li.appendChild(el('span', 'req-n', (i + 1) + '.'));
    li.appendChild(el('span', 'req-title', r.title));
    if (!FOLLOW) li.addEventListener('click', () => playRequest(r.song));
    if (!FOLLOW || r.by === MY_ID) {
      const x = el('button', 'req-x', '✕');
      x.title = FOLLOW ? 'Take back your request' : 'Remove this request';
      x.addEventListener('click', ev => { ev.stopPropagation(); FOLLOW ? takeBack(r.song) : dropRequest(r.song); });
      li.appendChild(x);
    }
    queue.appendChild(li);
  });
  if (!FOLLOW) return;
  const q = document.getElementById('req-search').value.trim().toLowerCase();
  const list = document.getElementById('req-songs');
  list.innerHTML = '';
  for (const [tag, heading] of REQUEST_GROUPS) {
    const songs = library.filter(x => x.tags.includes(tag) && (!q || x.title.toLowerCase().includes(q)));
    if (!songs.length) continue;
    list.appendChild(el('li', 'req-group', heading));
    for (const sng of songs) {
      const asked = requests.some(r => r.song === sng.file);
      const li = el('li', asked ? 'asked' : '', sng.title);
      li.appendChild(el('span', 'req-state', asked ? 'Requested' : 'Request'));
      if (!asked) li.addEventListener('click', () => askFor(sng.file));
      list.appendChild(li);
    }
  }
}
async function openRequests() {
  document.getElementById('req-panel').hidden = false;
  document.getElementById('req-title').textContent = FOLLOW ? 'Request a song' : 'Requests';
  document.getElementById('req-add').hidden = !FOLLOW;
  if (FOLLOW && !library.length) await loadLibrary();
  renderRequests();
}
function closeRequests() { document.getElementById('req-panel').hidden = true; }
function setupRequests() {
  document.getElementById('requests').addEventListener('click', openRequests);
  document.getElementById('req-close').addEventListener('click', closeRequests);
  document.getElementById('req-search').addEventListener('input', renderRequests);
  updateRequestButton();
}

/* ---------- Up Next (leader's phone only) ----------
   Below the last line: the next request on the list, or else a random song with the current song's first
   tag (another Americana after an Americana). Skip drops that request, or picks a different random song;
   Load plays it (a request comes off the list). */
let upNextPick = null;      // the random suggestion {song, title, tag}, kept until skipped or a new song loads
let upNextSkipped = [];     // random suggestions already skipped for this song
function upNextChoice() {
  const cur = currentSong && currentSong.file;
  const req = requests.find(r => r.song !== cur);
  if (req) return { song: req.song, title: req.title, request: true };
  const tag = currentSong && currentSong.meta.tags[0];
  if (!tag || !library.length) return null;
  if (!upNextPick || upNextPick.tag !== tag) {
    const pool = library.filter(x => x.tags.includes(tag) && x.file !== cur);
    let fresh = pool.filter(x => !upNextSkipped.includes(x.file));
    if (!fresh.length) { upNextSkipped = []; fresh = pool; }       // went through them all: start over
    if (!fresh.length) return null;
    const pick = fresh[Math.floor(Math.random() * fresh.length)];
    upNextPick = { song: pick.file, title: pick.title, tag };
  }
  return upNextPick;
}
function upNextEl() {
  const box = el('div', 'up-next'); box.id = 'up-next';
  const name = el('div', 'up-name');
  name.append(el('span', 'up-label', 'Up Next: '), el('span', 'up-title', ''), el('span', 'up-req', ''));
  const skip = el('button', '', 'Skip'), load = el('button', '', 'Load');
  skip.addEventListener('click', skipUpNext);
  load.addEventListener('click', loadUpNext);
  const btns = el('div', 'up-buttons'); btns.append(skip, load);
  box.append(name, btns);
  return box;
}
function drawUpNext() {
  const box = document.getElementById('up-next');
  if (!box) return;
  const c = upNextChoice();
  box.hidden = !c;
  if (!c) return;
  box.querySelector('.up-title').textContent = c.title;
  box.querySelector('.up-req').textContent = c.request ? ' · request' : '';
}
function skipUpNext() {
  const c = upNextChoice();
  if (!c) return;
  if (c.request) dropRequest(c.song);                     // redraws through setRequests
  else { upNextSkipped.push(c.song); upNextPick = null; drawUpNext(); }
}
async function loadUpNext() {
  const c = upNextChoice();
  if (!c) return;
  if (c.request) return playRequest(c.song);
  try { await loadSong(c.song); } catch (e) {}
  sendState(true);
}

// ---------- Follower ----------
let leaderSeen = false, pendingState = null, applyingState = false;
function setFollowStatus(text) {
  const el = document.getElementById('follow-status');
  el.textContent = text; el.hidden = !text;
}
async function applyLeader(m) {
  pendingState = m;
  if (applyingState) return;
  applyingState = true;
  try {
    while (pendingState) {
      const st = pendingState; pendingState = null;
      if (!st.song) continue;
      if (!currentSong || currentSong.file !== st.song) await loadSong(st.song);
      const keySel = document.getElementById('key'), capoSel = document.getElementById('capo');
      if (keySel.value !== st.key || (Number(capoSel.value) || 0) !== st.capo || preferEven !== st.even) {
        preferEven = st.even;
        keySel.value = st.key;
        capoSel.value = String(st.capo);
        applyKey();
      }
      if (speedMultiplier !== st.speed) setSpeed(st.speed);
      playing = st.playing;
      let target = st.p;                     // where the leader is now, allowing for the message's trip
      if (st.playing && scrollMap) {
        const lag = Math.min(1, Math.max(0, (Date.now() - st.at) / 1000));
        target = progressAtTime(songTime(st.p) + lag * st.speed);
      }
      const d = target - progress;
      setProgress(!st.playing || Math.abs(d) > 3 ? target : progress + d * 0.5);
      if (pendingState === null) setFollowStatus('');
    }
  } catch (e) {
    setFollowStatus('Could not load the song: ' + e.message);
  } finally { applyingState = false; }
}
async function startFollowing() {
  document.body.classList.add('follower');
  document.getElementById('title').textContent = 'Waiting for the leader…';
  setFollowStatus('Connecting…');
  try {
    room = await openRoom(FOLLOW, 'follower',
      m => {
        if (!m || m.hello) return;
        if (m.req) return;                     // another follower's request: the leader answers with the list
        if (m.bye) { playing = false; setRequests([]); setFollowStatus('The leader stopped sharing'); return; }
        leaderSeen = true;
        if (Array.isArray(m.requests)) setRequests(withPending(m.requests));
        applyLeader(m);
      },
      n => { if (leaderSeen && n === 0) setFollowStatus('Leader not connected'); },
      st => { if (st === 'lost') setFollowStatus('Connection lost — reload to rejoin'); });
    setFollowStatus('Waiting for the leader…');
    room.send({ hello: true });
  } catch (e) {
    setFollowStatus('Could not connect: ' + e.message);
  }
}

async function start() {
  document.documentElement.style.setProperty('--font-size', getFontSize() + 'px');
  // Offline support: the service worker (sw.js) keeps a copy of the site and every song on the phone
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});

  if (FOLLOW) {                       // a follower: no password, no controls; the leader picks everything
    setSpeed(DEFAULT_SPEED);
    requestAnimationFrame(tick);
    document.getElementById('font-minus').addEventListener('click', () => setFontSize(getFontSize() - 2));
    document.getElementById('font-plus').addEventListener('click', () => setFontSize(getFontSize() + 2));
    window.addEventListener('resize', () => { if (currentSong) { renderSong(currentSong); setProgress(progress); } });
    document.getElementById('share').addEventListener('click', showFollowerShare);
    document.getElementById('share-close').addEventListener('click', () => { document.getElementById('share-panel').hidden = true; });
    document.getElementById('share-send').addEventListener('click', sendLink);
    setupRequests();
    await startFollowing();
    return;
  }
  await unlock();

  // Which song? ?song=file.txt in the address, otherwise the first one in the index.
  const params = new URLSearchParams(location.search);
  let file = params.get('song');
  await loadLibrary();
  if (!file) { try { file = localStorage.getItem('lastSong'); } catch (e) {} }
  if (!file || !library.some(s => s.file === file)) file = library.length ? library[0].file : null;
  if (!file) { document.getElementById('title').textContent = 'No songs in songs/index.json'; return; }
  try {
    await loadSong(file);
  } catch (e) {
    document.getElementById('title').textContent = e.message;
  }

  setupLyricDrag();   // drag / flick / tap on the lyrics

  // Keys (desktop testing now; a Bluetooth page-turner pedal later sends the same keys)
  // Pedal / keyboard. A Bluetooth page-turner pedal pairs as a keyboard and sends Page Down / Page Up
  // (or arrows): here those nudge the SPEED, since that is what drifts mid-song. Space pauses.
  document.addEventListener('keydown', ev => {
    if (ev.target.tagName === 'INPUT' || ev.target.tagName === 'SELECT') return;   // typing in the search box
    if (['ArrowDown', 'PageDown', 'ArrowRight'].includes(ev.key)) { ev.preventDefault(); nudgeSpeed(+SPEED_STEP); }
    if (['ArrowUp', 'PageUp', 'ArrowLeft'].includes(ev.key)) { ev.preventDefault(); nudgeSpeed(-SPEED_STEP); }
    if (ev.key === ' ') { ev.preventDefault(); togglePause(); }
  });

  document.getElementById('key').addEventListener('change', ev => { applyKey(); ev.target.blur(); });   // blur: pedal keys must not change the key
  document.getElementById('capo').addEventListener('change', ev => { applyKey(); ev.target.blur(); });
  document.getElementById('speed').addEventListener('input', ev => setSpeed(Number(ev.target.value)));
  document.getElementById('play').addEventListener('click', togglePause);
  document.getElementById('pace').addEventListener('click', ev => { togglePace(); ev.target.blur(); });   // blur: pedal keys
  setupPicker();
  setSpeed(DEFAULT_SPEED);
  setPlaying(false);
  requestAnimationFrame(tick);
  document.getElementById('font-minus').addEventListener('click', () => setFontSize(getFontSize() - 2));
  document.getElementById('font-plus').addEventListener('click', () => setFontSize(getFontSize() + 2));
  document.getElementById('share').addEventListener('click', showSharePanel);
  document.getElementById('share-close').addEventListener('click', () => { document.getElementById('share-panel').hidden = true; });
  document.getElementById('share-stop').addEventListener('click', stopSharing);
  document.getElementById('share-send').addEventListener('click', sendLink);
  setupRequests();

  // Re-wrap when the phone rotates
  window.addEventListener('resize', () => { if (currentSong) { renderSong(currentSong); setProgress(progress); } });
}

start();
