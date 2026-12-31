'use strict';
// The folder format every SE EDIT video uses, and which files belong where.
const path = require('path');

const VIDEO = new Set(['.mp4', '.mov', '.m4v', '.mkv', '.avi', '.mxf', '.webm', '.mts', '.m2ts', '.insv']);
const AUDIO = new Set(['.wav', '.mp3', '.m4a', '.aac', '.aif', '.aiff', '.flac', '.ogg']);
const IMAGE = new Set(['.jpg', '.jpeg', '.png', '.webp', '.tif', '.tiff', '.gif', '.heic']);

const DIRS = {
  main: ['1 Footage', 'Main cam'], hero: ['1 Footage', 'Hero cam'], other: ['1 Footage', 'Other clips'], gameplay: ['1 Footage', 'Gameplay'],
  articles: ['2 Assets', 'Articles'], quotes: ['2 Assets', 'Quotes'], trailers: ['2 Assets', 'Trailers'], images: ['2 Assets', 'Images'],
  graphics: ['3 Graphics'],
  music: ['4 Audio', 'Music'], sfx: ['4 Audio', 'Sound effects'], voice: ['4 Audio', 'Voiceover'],
  project: ['5 Project'], exports: ['6 Exports'], data: ['SE EDIT data'],
};
const LABEL = { main: 'Main cam', hero: 'Hero cam', other: 'Other clips', gameplay: 'Gameplay', trailers: 'Trailers', images: 'Images', articles: 'Articles', quotes: 'Quotes', voice: 'Voiceover', music: 'Music', sfx: 'Sound effects', graphics: 'Graphics' };

const dirFor = (root, kind) => path.join(root, ...DIRS[kind]);

function fileType(p) {
  const e = path.extname(p).toLowerCase();
  if (path.basename(p).startsWith('.')) return null;
  return VIDEO.has(e) ? 'video' : AUDIO.has(e) ? 'audio' : IMAGE.has(e) ? 'image' : null;
}

/** Names that are safe on Windows and Mac. */
function safeName(s, max = 80) {
  return String(s || '').normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '').slice(0, max).trim() || 'Untitled';
}

/** Which camera a clip came from, as a stable key and a readable name. */
function cameraOf(info) {
  const make = String(info.make || '').trim(), model = String(info.model || '').trim();
  const label = [model.toLowerCase().includes(make.toLowerCase()) ? '' : make, model].filter(Boolean).join(' ') || 'Unknown camera';
  return { key: label.toLowerCase(), label };
}

/** First guess at a camera's job. Luke's own choice, once made, always wins. */
function guessRole(cam) {
  if (/gopro|dji|insta360|hero|action/i.test(cam.label)) return 'hero';
  if (/ilme|ilce|sony|canon|nikon|panasonic|blackmagic|fuji|lumix/i.test(cam.label)) return 'main';
  return 'other';
}

module.exports = { DIRS, LABEL, dirFor, fileType, safeName, cameraOf, guessRole };
