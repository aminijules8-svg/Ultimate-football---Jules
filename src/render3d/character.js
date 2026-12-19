// Rigged, skinned football character built from public/models/player.glb (tools/blender/build_player_mh.py:
// MakeHuman body + CC0/CMU motion) and public/models/tex/* (tools/assets/textures.py). Each player is a SkeletonUtils
// clone with its own kit atlas, tinted skin, hair-atlas material, morph-target body type and AnimationMixer.
import * as THREE from 'three';
import { jointAngles, correctiveWeights, applyCorrectives, makeJointRig } from './correctives.js';
import { SpringSet } from './springs.js';
import { twoBone, reachHand, shoulderTarget, fivePoint } from './reach.js';
import { composeSkin, toneFromColor } from './skintone.js';
import { stainStamps, StainLog, SWEAT_ZONES } from './kitwear.js';
import { paintBoots, bootFinish } from '../world/boots.js';
import { sponsorMark } from '../world/sponsors.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { makeBlob } from './environment.js';
import { ARCH } from '../world/archetypes.js';

export const ACTIONS = ['', 'pass_short', 'pass_long', 'shot', 'shot_finesse', 'header', 'tackle_stand', 'throw_in', 'fall', 'get_up', 'gk_catch', 'referee_whistle',
  'skill_stepover', 'skill_dragback', 'skill_roulette', 'skill_ballroll', 'skill_heelchop', 'skill_flick', 'fake_shot', 'turn_L', 'turn_R', 'stop2', 'trap_chest', 'trap_thigh', 'stumble',
  'gk_throw', 'gk_punt', 'gk_catch_high', 'gk_catch_low'];  // keeper distribution and catches by height (Mixamo); new codes go at the end so old codes keep their meaning
export const actionCode = name => Math.max(0, ACTIONS.indexOf(name));

// Locomotion clips: name, the speed (m/s) the cycle was authored for (used to scale stride timing)
// (replaced at load time by public/models/clips.json: measured ground speed + left-foot touchdown phase)
// Each loop carries its travel direction in the body frame: f forward, b back-pedal, l / r side-steps, fl / fr / bl / br
// diagonal jogs (blended in eight directions at jog pace), gl / gr the goalkeeper's side-steps (they replace l / r for keepers).
const DIR_ANGLE = { f: 0, fl: 45, l: 90, bl: 135, b: 180, br: -135, r: -90, fr: -45 };
let LOCO = [['idle', 0, 'f'], ['walk', 1.0, 'f'], ['jog', 2.8, 'f'], ['run', 6.3, 'f'], ['sprint', 9.5, 'f']], LOCO_PHASE = {}, CONTACT = {}, VARIANTS = {};  // VARIANTS: base loop -> alternative loops (gait variety per player)
// legacy HSN hairstyle index (16 names in game.js) -> MakeHuman hair mesh in the glb (hair_none = bald, brows/lashes only)
// short03 (long side fringe over one eye) is no longer used: Curly → afro01, Twists → braid01
// one mesh per name (HSN in game.js, saved indices kept): Crop, Short, Afro, Bald, Long, Buzz, Mohawk, Curly top, Bun, Dreads, Side part, Fade, Slick back, Cornrows, Wavy long, Twists, Long dreads, Braids
const HAIR_MAP = ['crop', 'short02', 'afro01', 'none', 'long01', 'buzz', 'mohawk', 'curlytop', 'ponytail01', 'dreads', 'short01', 'fade', 'short03', 'cornrows', 'bob01', 'twists', 'dreadsl', 'braid01'];
export const HAIR_MESH_OF = i => HAIR_MAP[i % HAIR_MAP.length];
const HAIR_FALLBACK = { crop: 'short04', buzz: 'short04', mohawk: 'short01', curlytop: 'afro01', dreads: 'braid01', fade: 'short04', cornrows: 'braid01', twists: 'braid01', dreadsl: 'braid01', short03: 'short02' };  // older glbs without the generated styles
const SKINS = ['african', 'asian', 'caucasian'];
// goal celebrations, keys 1-8 during the goal (pad A/B/X/Y pick 5-8)
// celebration and reaction clips (Phase B): played once, feet locked unless the move leaves the ground
const CELEB = /^(celebrate_|hug$|hand_slap$|react_)/, FLIGHT = /^celebrate_(backflip|jumpspin|spin|jump|knee_slide)$/;  // no foot lock (airborne, or sliding on the knees)
export const CELS = ['celebrate_cheer', 'celebrate_knee_slide', 'celebrate_point_sky', 'celebrate_dance', 'celebrate_fists', 'celebrate_salute', 'celebrate_shush', 'celebrate_heart'];  // = KEY_MOVES in src/match/celebration.js
const boneKey = n => n.replace(/^mixamorig:?/, '');

export const characterAssets = {
  ready: false, gen: 0, scene: null, clips: {}, error: null, tex: {}, skinAvg: {},
  load(url = '/models/player.glb') {
    if (this.loading) return this.loading;
    const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder), tl = new THREE.TextureLoader();
    const tex = (name, srgb = true) => new Promise(res => tl.load(`/models/tex/${name}`, t => { t.flipY = false; if (srgb) t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; res(t); }, undefined, () => res(null)));
    const meta = fetch('/models/tex/tex.json').then(r => r.json()).catch(() => ({ skins: {} }));
    const masks = fetch('/models/tex/masks.json').then(r => r.json()).then(m => { this.masks = m; }).catch(() => {});
    const strideMeta = fetch('/models/clips.json').then(r => r.json()).catch(() => null);
    const glb = new Promise(resolve => loader.load(url, gltf => resolve(gltf), undefined, err => { this.error = err; console.warn('[character] glb failed to load, keeping primitive players', err); resolve(null); }));
    this.loading = Promise.all([glb, meta, strideMeta.then(x => masks.then(() => x)), ...SKINS.map(k => tex(`skin_${k}.webp`)), tex('eyes.webp'), tex('hair_atlas.webp'), tex('skin_detail.webp', false), tex('skin_mask_a.png', false), tex('skin_mask_b.png', false), tex('skin_muscle.png', false)]).then(([gltf, m, sm, ...t]) => {
      if (!gltf) return this;
      if (sm) { LOCO = [['idle', 0, 'f'], ...Object.entries(sm).filter(([, v]) => v.speed > 0.2 && !v.variant).sort((a, b) => a[1].speed - b[1].speed).map(([k, v]) => [k, v.speed, v.dir || 'f'])]; LOCO_PHASE = Object.fromEntries(Object.entries(sm).map(([k, v]) => [k, v.phase0])); CONTACT = sm._contact || {}; VARIANTS = {}; for (const [k, v] of Object.entries(sm)) if (v.variant) (VARIANTS[v.variant] = VARIANTS[v.variant] || []).push([k, v.speed]); }
      SKINS.forEach((k, i) => { this.tex[k] = t[i]; this.skinAvg[k] = new THREE.Color().setRGB(...(m.skins[k] || [150, 110, 80]).map(x => x / 255), THREE.SRGBColorSpace); });
      this.tex.eyes = t[3]; this.tex.hair = t[4];
      if (t[5] && t[6] && t[7]) this.skinSet = { detail: t[5], a: t[6], b: t[7], muscle: t[8] };  // one skin set for every tone (tools/assets/skin_gen.py; muscle normals baked by the build)
      this.scene = gltf.scene;
      // clips: keep rotations everywhere and translation on the hips only, so bone scaling (height) is never overwritten
      gltf.animations.forEach(c => { c.tracks = c.tracks.filter(tr => tr.name.endsWith('.quaternion') || (tr.name.endsWith('.position') && /Hips\.position$/.test(tr.name))); this.clips[c.name] = c; });
      const sphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 2.4);
      this.scene.traverse(o => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = false; o.frustumCulled = true; o.geometry.boundingSphere = sphere.clone(); if (o.isSkinnedMesh) o.boundingSphere = sphere.clone(); } });
      this.kick = { sum: 0, n: 0, max: 0 }; this.snap = { sum: 0, n: 0, max: 0 };
      this.ready = true; this.gen++; return this;
    });
    return this.loading;
  },
  /** The skin texture for melanin m and haemoglobin h, composed from the tone-neutral detail and region masks
   *  (src/render3d/skintone.js); stored as tex['gen:m:h:y'] so skinVariant and skinNormal treat it like a photo. Tones
   *  are rounded (0.01 melanin, 0.05 haemoglobin and undertone) and a match only uses a handful, so composites are shared. */
  genSkin(m, h = 0.5, y = 0.5) {
    const G = this.skinSet; if (!G) return null;
    const q = (v, s) => Math.round(Math.max(0, Math.min(1, v)) * s) / s; m = q(m, 100); h = q(h, 20); y = q(y, 20);
    const key = `gen:${m}:${h}:${y}`; if (this.tex[key]) return key;
    if (!G.px) {  // pixels once: draw each image to a canvas and read it back
      const read = (img, grey) => { const c = document.createElement('canvas'); c.width = img.width; c.height = img.height; const k = c.getContext('2d', { willReadFrequently: true }); k.drawImage(img, 0, 0); const d = k.getImageData(0, 0, c.width, c.height).data;
        if (!grey) return d; const g = new Uint8Array(c.width * c.height); for (let i = 0; i < g.length; i++) g[i] = d[i * 4]; return g; };
      G.w = G.detail.image.width; G.h = G.detail.image.height; G.px = { d: read(G.detail.image, true), a: read(G.a.image), b: read(G.b.image) };
    }
    const c = document.createElement('canvas'); c.width = G.w; c.height = G.h; const k = c.getContext('2d'), img = k.createImageData(G.w, G.h);
    composeSkin(m, h, G.px.d, G.px.a, G.px.b, img.data, y); k.putImageData(img, 0, 0);
    const t = new THREE.CanvasTexture(c); t.flipY = false; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; this.tex[key] = t;
    return key;
  },
  /** Detail normal map from a skin texture (luminance as height, Sobel), built once per skin. */
  skinNormal(key) {
    if (key.startsWith('gen:') && this.skinSet) {  // every generated tone shares one map: the pores' normals on top of the baked muscle definition
      this._sn = this._sn || {}; if (this._sn.gen) return this._sn.gen;
      const d = heightToNormal(this.skinSet.detail.image, 2.2, 1024), M = this.skinSet.muscle && this.skinSet.muscle.image;
      if (M) {
        const c = d.image, k = c.getContext('2d'), a = k.getImageData(0, 0, c.width, c.height), m = document.createElement('canvas'); m.width = c.width; m.height = c.height;
        const mk = m.getContext('2d'); mk.drawImage(M, 0, 0, c.width, c.height); const b = mk.getImageData(0, 0, c.width, c.height).data, o = a.data;
        for (let i = 0; i < o.length; i += 4) {  // whiteout blend: add the slopes, multiply the up components
          const x = (o[i] / 127.5 - 1) + (b[i] / 127.5 - 1), y = (o[i + 1] / 127.5 - 1) + (b[i + 1] / 127.5 - 1), z = (o[i + 2] / 127.5 - 1) * (b[i + 2] / 127.5 - 1), l = Math.hypot(x, y, z) || 1;
          o[i] = (x / l * 0.5 + 0.5) * 255; o[i + 1] = (y / l * 0.5 + 0.5) * 255; o[i + 2] = (z / l * 0.5 + 0.5) * 255;
        }
        k.putImageData(a, 0, 0); d.needsUpdate = true;
      }
      return (this._sn.gen = d);
    }
    this._sn = this._sn || {}; if (key in this._sn) return this._sn[key];
    const img = this.tex[key] && this.tex[key].image; this._sn[key] = img ? heightToNormal(img, 2.2, 1024) : null; return this._sn[key];
  },
  /** Skin texture with facial hair (0 none, 1 stubble, 2 short, 3 full; in the hair colour) and/or keeper
   *  gloves painted in through the UV masks from the build. Colours are pre-divided by the material tint. */
  skinVariant(key, { beard = 0, hairColor = '#14100c', gloves = null, tint = null, acc = null } = {}) {
    const A_ = acc || {}, base = this.tex[key]; if (!base || !this.masks) return base;  // hands are always repainted (see below), so every tone gets a variant
    const id = [key, beard, hairColor, gloves, A_.sleeve, A_.wrist, A_.band, tint && tint.getHexString()].join('|'); this._var = this._var || new Map();
    if (this._var.has(id)) return this._var.get(id);
    const img = base.image, W = img.width, H = img.height, c = document.createElement('canvas'); c.width = W; c.height = H; const k = c.getContext('2d'); k.drawImage(img, 0, 0);
    const un = col => { const q = new THREE.Color(col); if (tint) { q.r = Math.min(1, q.r / tint.r); q.g = Math.min(1, q.g / tint.g); q.b = Math.min(1, q.b / tint.b); } return '#' + q.getHexString(); };
    const tri = (ctx, t, f) => { ctx.beginPath(); ctx.moveTo(t[0] * W, (1 - t[1]) * H); ctx.lineTo(t[2] * W, (1 - t[3]) * H); ctx.lineTo(t[4] * W, (1 - t[5]) * H); ctx.closePath(); f(); };
    if (beard) {
      const m = document.createElement('canvas'); m.width = W; m.height = H; const mk = m.getContext('2d');
      for (const t of this.masks.beard || []) { mk.fillStyle = `rgba(0,0,0,${((t[6] + t[7] + t[8]) / 3).toFixed(3)})`; tri(mk, t, () => mk.fill()); }
      const b = document.createElement('canvas'); b.width = W; b.height = H; const bk = b.getContext('2d');
      bk.filter = `blur(${Math.round(W / 170)}px)`; bk.drawImage(m, 0, 0); bk.filter = 'none';
      bk.globalCompositeOperation = 'destination-in'; bk.fillStyle = bk.createPattern(stubbleNoise([0, 0.38, 0.66, 0.86][beard] || 0.5), 'repeat'); bk.fillRect(0, 0, W, H);  // hair-like speckle, denser for fuller beards
      bk.globalCompositeOperation = 'source-in'; bk.fillStyle = un(hairColor); bk.fillRect(0, 0, W, H);
      k.globalAlpha = [0, 0.55, 0.85, 1][beard] || 0; k.drawImage(b, 0, 0); k.globalAlpha = 1;
    }
    const paint = (list, col) => { if (!col || !list) return; k.fillStyle = un(col); for (const t of list) tri(k, t, () => { k.fill(); k.strokeStyle = k.fillStyle; k.lineWidth = 2; k.stroke(); }); };
    paint(this.masks.arms, A_.sleeve); paint(this.masks.wrist, A_.wrist); paint(this.masks.band, A_.band);
    if (gloves) { k.fillStyle = un(gloves); for (const t of this.masks.hands || []) tri(k, t, () => { k.fill(); k.strokeStyle = k.fillStyle; k.lineWidth = 2; k.stroke(); }); }
    else if (this.masks.hands && this.masks.wrist && !key.startsWith('gen:')) {  // the MakeHuman hand region is painted light for every tone: bring it to the forearm colour
      let r = 0, g = 0, bl = 0, n = 0;
      for (const t of this.masks.wrist.slice(0, 40)) { const px = Math.round((t[0] + t[2] + t[4]) / 3 * W), py = Math.round((1 - (t[1] + t[3] + t[5]) / 3) * H); const d = k.getImageData(Math.max(0, Math.min(W - 1, px)), Math.max(0, Math.min(H - 1, py)), 1, 1).data; if (d[3]) { r += d[0]; g += d[1]; bl += d[2]; n++; } }
      if (n) { k.fillStyle = `rgba(${Math.round(r / n)},${Math.round(g / n)},${Math.round(bl / n)},0.82)`; for (const t of this.masks.hands) tri(k, t, () => { k.fill(); k.strokeStyle = k.fillStyle; k.lineWidth = 2; k.stroke(); }); }
    }
    const tx = new THREE.CanvasTexture(c); tx.flipY = false; tx.colorSpace = THREE.SRGBColorSpace; tx.anisotropy = 4;
    this._var.set(id, tx); if (this._var.size > 16) { const [k0, t0] = this._var.entries().next().value; t0.dispose(); this._var.delete(k0); }
    return tx;
  },
  /** Knit fabric normal map in the kit-atlas layout (flat on the skin and boot rows). */
  kitNormal() {
    if (this._kn) return this._kn;
    const c = document.createElement('canvas'); c.width = c.height = A; const k = c.getContext('2d'), d = k.createImageData(A, A);
    const [bootY] = ROWS.skin;  // rows below (skin, boots) stay flat
    for (let y = 0; y < A; y++) for (let x = 0; x < A; x++) {
      const i = (y * A + x) * 4; let nx = 0, ny = 0;
      if (y < bootY) {  // interlocked knit: staggered 4 px loops + faint horizontal rib
        const row = y >> 2, px = (x + (row & 1) * 2) & 3, py = y & 3;
        nx = (px - 1.5) * 0.11; ny = (py - 1.5) * 0.09 + Math.sin(y * 0.8) * 0.04;
        // folds where cloth bunches (their depth follows the joints at runtime through normalScale): shirt above the hem,
        // under the arms, shorts at the hem and the crotch, socks round the ankle
        const v = 1 - y / A, u = x / A, band = (a, b, f) => Math.max(0, Math.min(1, (v - a) / f, (b - v) / f));
        const wave = (ph, amp) => { const w = Math.cos(ph) * amp; ny += w; return w; };
        if (v > 0.5 && v < 0.6) wave(y * 0.55 + Math.sin(x * 0.045) * 2.5, 0.32 * band(0.5, 0.6, 0.03));
        const side = Math.max(0, 1 - Math.min(Math.abs(u - 0.5), u, 1 - u) / 0.07);  // u 0 / .5 are the flanks
        if (v > 0.84 && v < 0.99 && side) { const w = Math.cos((x + y) * 0.5) * 0.3 * side * band(0.84, 0.99, 0.04); nx += w; ny += w * 0.6; }
        if (v > 0.25 && v < 0.3) wave(y * 0.6 + Math.sin(x * 0.06) * 2, 0.26 * band(0.25, 0.3, 0.015));
        if (v > 0.33 && v < 0.4) { const c = Math.max(0, 1 - Math.min(Math.abs(u - 0.25), Math.abs(u - 0.75)) / 0.05); nx += Math.cos(x * 0.7 - y * 0.3) * 0.22 * c * band(0.33, 0.4, 0.02); }
        if (v > 0.152 && v < 0.175) wave(y * 0.9, 0.24 * band(0.152, 0.175, 0.008));
      }
      d.data[i] = 128 + nx * 127; d.data[i + 1] = 128 + ny * 127; d.data[i + 2] = 255; d.data[i + 3] = 255;
    }
    k.putImageData(d, 0, 0);
    const t = new THREE.CanvasTexture(c); t.flipY = false; t.wrapS = THREE.RepeatWrapping; t.anisotropy = 4; this._kn = t; return t;
  },
};

const _stub = {};
function stubbleNoise(density) {  // speckle alpha (hair dots), one 128px tile per density
  if (_stub[density]) return _stub[density]; const c = document.createElement('canvas'); c.width = c.height = 128; const k = c.getContext('2d'), d = k.createImageData(128, 128); let s = 7;
  for (let i = 0; i < 128 * 128; i++) { s = (s * 16807) % 2147483647; d.data[i * 4 + 3] = (s % 1000) < density * 1000 ? 140 + (s % 115) : 0; }
  k.putImageData(d, 0, 0); return (_stub[density] = c);
}
function heightToNormal(img, strength, max) {
  const sc = Math.min(1, max / Math.max(img.width, img.height)), w = Math.round(img.width * sc), h = Math.round(img.height * sc);
  const c = document.createElement('canvas'); c.width = w; c.height = h; const k = c.getContext('2d'); k.drawImage(img, 0, 0, w, h);
  const src = k.getImageData(0, 0, w, h).data, L = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) L[i] = (src[i * 4] * 0.3 + src[i * 4 + 1] * 0.59 + src[i * 4 + 2] * 0.11) / 255;
  const out = k.createImageData(w, h), o = out.data, at = (x, y) => L[Math.min(h - 1, Math.max(0, y)) * w + Math.min(w - 1, Math.max(0, x))];
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = (at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x - 1, y) + at(x - 1, y + 1));
    const dy = (at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1)) - (at(x - 1, y - 1) + 2 * at(x, y - 1) + at(x + 1, y - 1));
    let nx = -dx * strength, ny = -dy * strength, nz = 1; const n = Math.hypot(nx, ny, nz); nx /= n; ny /= n; nz /= n;
    const i = (y * w + x) * 4; o[i] = (nx * 0.5 + 0.5) * 255; o[i + 1] = (ny * 0.5 + 0.5) * 255; o[i + 2] = (nz * 0.5 + 0.5) * 255; o[i + 3] = 255;
  }
  k.putImageData(out, 0, 0); const t = new THREE.CanvasTexture(c); t.flipY = false; t.anisotropy = 4; return t;
}

// ---------------------------------------------------------------- kit atlas (512x512) ----------
// Atlas rows (v from bottom, see build_player_mh.py kit_uv): boots 0-.10, skin .10-.15, socks .15-.25,
// shorts .25-.40, sleeves .40-.50, torso .50-1.0. Torso: front centre u=.25, back centre u=.75.
const A = 512, row = (v0, v1) => [Math.round((1 - v1) * A), Math.round((v1 - v0) * A)];
const ROWS = { torso: row(0.5, 1), sleeves: row(0.4, 0.5), shorts: row(0.25, 0.4), socks: row(0.15, 0.25), skin: row(0.10, 0.15), boots: row(0, 0.10) };

/** Draw one of the 12 legacy kit patterns into a w x h box at the current origin (ported from shirtTex). */
export function drawPattern(k, w, h, c1, c2, d) {
  k.save(); k.scale(w / 128, h / 128);
  k.fillStyle = c1; k.fillRect(0, 0, 128, 128); k.fillStyle = c2;
  if (d == 1) for (let i = 0; i < 8; i += 2) k.fillRect(i * 16, 0, 16, 128);
  else if (d == 2) for (let i = 0; i < 8; i += 2) k.fillRect(0, i * 16, 128, 16);
  else if (d == 3) k.fillRect(0, 0, 64, 128);
  else if (d == 4) { k.beginPath(); k.moveTo(0, 40); k.lineTo(0, 80); k.lineTo(128, 88); k.lineTo(128, 48); k.fill(); }
  else if (d == 5) for (let i = 0; i < 4; i++) { k.beginPath(); k.moveTo(0, i * 32); k.lineTo(64, i * 32 + 22); k.lineTo(128, i * 32); k.lineTo(128, i * 32 + 10); k.lineTo(64, i * 32 + 32); k.lineTo(0, i * 32 + 10); k.fill(); }
  else if (d == 6) for (let i = 0; i < 16; i++) k.fillRect(i * 8 + 3, 0, 2, 128);
  else if (d == 7) { for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) if ((i + j) & 1) k.fillRect(i * 16, j * 16, 16, 16); }
  else if (d == 8) k.fillRect(0, 36, 128, 22);
  else if (d == 9) { const q = k.createLinearGradient(0, 0, 0, 128); q.addColorStop(0, c1); q.addColorStop(1, c2); k.fillStyle = q; k.fillRect(0, 0, 128, 128); }
  else if (d == 10) { for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) { k.beginPath(); k.arc(i * 16 + 8, j * 16 + 8, 4, 0, 7); k.fill(); } }
  else if (d == 11) for (let i = -2; i < 10; i += 2) { k.beginPath(); k.moveTo(i * 16, 0); k.lineTo(i * 16 + 16, 0); k.lineTo(i * 16 + 144, 128); k.lineTo(i * 16 + 128, 128); k.fill(); }
  else if (d == 12) for (let i = 0; i < 16; i += 2) k.fillRect(0, i * 8, 128, 4);  // thin hoops
  else if (d == 13) { k.beginPath(); k.moveTo(128, 40); k.lineTo(128, 80); k.lineTo(0, 88); k.lineTo(0, 48); k.fill(); }  // sash, other shoulder
  else if (d == 14) { k.fillRect(0, 0, 64, 64); k.fillRect(64, 64, 64, 64); }  // quarters
  else if (d == 15) { const q = k.createLinearGradient(0, 0, 128, 0); q.addColorStop(0, c1); q.addColorStop(.5, c2); q.addColorStop(1, c1); k.fillStyle = q; k.fillRect(0, 0, 128, 128); }  // side fade
  else if (d == 16) k.fillRect(52, 0, 24, 128);  // centre stripe
  else if (d == 17) { for (let i = 0; i < 16; i++) k.fillRect(0, i * 8 + 3, 128, 1.5); }  // pinstripe hoops
  else if (d == 18) { k.fillRect(0, 0, 128, 14); k.fillRect(0, 118, 128, 10); }  // retro collar and hem bands
  else if (d == 19) { for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) if ((i + j) & 1) { k.beginPath(); k.moveTo(i * 16, j * 16 + 16); k.lineTo(i * 16 + 16, j * 16 + 16); k.lineTo(i * 16 + 8, j * 16); k.fill(); } }  // triangles
  else if (d == 20) { k.save(); k.globalAlpha = .16; for (let i = 0; i < 32; i++) k.fillRect(i * 4, 0, 2, 128); k.restore(); }  // tonal texture
  else if (d == 21) { k.fillRect(0, 28, 128, 4); k.fillRect(0, 36, 128, 2); }  // modern minimal
  else if (d == 22) { for (let j = 0; j < 4; j++) { k.beginPath(); for (let i = 0; i <= 8; i++) k.lineTo(i * 16, j * 32 + (i % 2 ? 0 : 12)); for (let i = 8; i >= 0; i--) k.lineTo(i * 16, j * 32 + (i % 2 ? 0 : 12) + 8); k.closePath(); k.fill(); } }  // zigzag
  else if (d == 23) { for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const cx = i * 32 + 16, cy = j * 32 + 16; k.beginPath(); k.moveTo(cx, cy - 15); k.lineTo(cx + 12, cy); k.lineTo(cx, cy + 15); k.lineTo(cx - 12, cy); k.closePath(); k.fill(); } }  // diamonds
  k.restore();
}
export const KIT_DESIGNS = ['Solid', 'Stripes', 'Hoops', 'Halves', 'Sash', 'Chevrons', 'Pinstripes', 'Checkers', 'Chest band', 'Gradient', 'Dots', 'Diagonals', 'Thin hoops', 'Reverse sash', 'Quarters', 'Side fade', 'Centre stripe', 'Pinstripe hoops', 'Retro bands', 'Triangles', 'Tonal texture', 'Modern minimal', 'Zigzag', 'Diamonds'];

function textFit(k, text, x, y, maxW, px, weight = '800', outline = 0) {
  k.font = `${weight} ${px}px system-ui, sans-serif`;
  while (k.measureText(text).width > maxW && px > 8) { px -= 1; k.font = `${weight} ${px}px system-ui, sans-serif`; }
  if (outline) { k.lineJoin = 'round'; k.lineWidth = outline; k.strokeText(text, x, y); }
  k.fillText(text, x, y);
}

const readable = hex => { const c = new THREE.Color(hex); return (0.299 * c.r + 0.587 * c.g + 0.114 * c.b) > 0.55 ? '#111318' : '#f7f7f2'; };

/**
 * kit: { c1 (shirt), c2 (shorts/secondary), design (0-23), socks, number, name, sponsor, spPos ('chest'|'back'|'sleeve'), collar, cuff, badge:{bg,fg,letter,img}, skin, boots:[c1,c2], boot, sleeves }
 */
export function makeKitTexture(kit) {
  const c = document.createElement('canvas'); c.width = c.height = A; const k = c.getContext('2d');
  const { c1, c2 = c1, design = 0, socks = c1, skin = '#c68642', boots = ['#111', '#eee'] } = kit;
  const ink = readable(c1);
  // torso (front half u 0-.5, back half .5-1)
  let [y, h] = ROWS.torso; k.save(); k.translate(0, y); drawPattern(k, A, h, c1, c2, design); k.restore();
  // fabric weave
  k.save(); k.globalAlpha = 0.07; for (let i = 0; i < A; i += 3) { k.fillStyle = i % 6 ? '#000' : '#fff'; k.fillRect(0, i, A, 1); } k.restore();
  // collar: optional contrast band, then shading at the top of the torso row
  if (kit.collar) { k.fillStyle = kit.collar; k.fillRect(0, y, A, 11); }
  k.save(); const g = k.createLinearGradient(0, y, 0, y + 14); g.addColorStop(0, 'rgba(0,0,0,.35)'); g.addColorStop(1, 'rgba(0,0,0,0)'); k.fillStyle = g; k.fillRect(0, y, A, 14); k.restore();
  const spInk = kit.sponsor ? (kit.spInk || readable(design == 8 || design == 18 ? c2 : c1)) : null;
  if (kit.sponsor && (kit.spPos || 'chest') === 'back') { k.save(); k.translate(384, y + 190); k.scale(-1, 1); k.fillStyle = spInk; k.textAlign = 'center'; k.textBaseline = 'middle'; textFit(k, kit.sponsor, 0, 0, 150, 20, '800'); k.restore(); }
  // back: name + number (reads correctly from behind)
  k.textAlign = 'center'; k.textBaseline = 'middle'; k.fillStyle = ink; k.strokeStyle = ink === '#111318' ? 'rgba(255,255,255,.85)' : 'rgba(0,0,0,.7)';
  k.save(); k.translate(384, 0); k.scale(-1, 1);
  if (kit.name) textFit(k, String(kit.name).toUpperCase(), 0, y + 34, 120, 22, '700', 4);
  if (kit.number != null) textFit(k, String(kit.number), 0, y + 96, 110, 96, '800', 8);
  k.restore();
  // front: sponsor (mirrored so it reads correctly from the front), badge on the player's left chest
  if (kit.sponsor && (kit.spPos || 'chest') === 'chest') { k.save(); k.translate(128, y + 112); k.scale(-1, 1); k.fillStyle = spInk; k.textAlign = 'center'; k.textBaseline = 'middle'; const tw = Math.min(150, k.measureText(kit.sponsor).width); textFit(k, kit.sponsor, 10, 0, 136, 22, '800'); sponsorMark(k, kit.sponsor, -66, 0, 10, spInk); k.restore(); }
  let onBadge = null;
  if (kit.badge) {
    const b = kit.badge, bx = 84, by = y + 48, ready = () => b.img && b.img.complete && b.img.naturalWidth > 0;
    const draw = () => { k.save(); k.translate(bx, by);
      if (ready()) { k.scale(-1, 1); k.drawImage(b.img, -16, -16, 32, 32); }  // the club crest, mirrored like the rest of the front
      else { k.fillStyle = b.bg || '#fff'; k.beginPath(); k.moveTo(-13, -14); k.lineTo(13, -14); k.lineTo(13, 6); k.lineTo(0, 16); k.lineTo(-13, 6); k.closePath(); k.fill(); k.fillStyle = b.fg || '#222'; k.scale(-1, 1); textFit(k, b.letter || '', 0, -1, 20, 16); }
      k.restore(); };
    draw(); if (b.img && !ready()) onBadge = draw;
  }
  // sleeves
  [y, h] = ROWS.sleeves; k.save(); k.translate(0, y); drawPattern(k, A, h, kit.sleeves || c1, c2, design == 9 ? 9 : 0); k.restore();
  if (kit.cuff) { k.fillStyle = kit.cuff; k.fillRect(0, y + h - 7, A, 7); } else { k.fillStyle = 'rgba(0,0,0,.25)'; k.fillRect(0, y + h - 5, A, 5); } // sleeve cuff
  if (kit.sponsor && kit.spPos === 'sleeve') { k.save(); k.translate(128, y + h * .45); k.scale(-1, 1); k.fillStyle = readable(kit.sleeves || c1); k.textAlign = 'center'; k.textBaseline = 'middle'; textFit(k, kit.sponsor, 0, 0, 90, 14, '800'); sponsorMark(k, kit.sponsor, 0, -14, 6, readable(kit.sleeves || c1)); k.restore(); }
  // shorts
  [y, h] = ROWS.shorts; k.fillStyle = c2; k.fillRect(0, y, A, h); k.fillStyle = c1; k.fillRect(0, y + 6, A, 3);
  // socks: main colour + two bands
  [y, h] = ROWS.socks; k.fillStyle = socks; k.fillRect(0, y, A, h); k.fillStyle = readable(socks) === '#111318' ? 'rgba(0,0,0,.35)' : 'rgba(255,255,255,.45)'; k.fillRect(0, y + 6, A, 4); k.fillRect(0, y + 14, A, 4);
  // skin
  [y, h] = ROWS.skin; k.fillStyle = skin; k.fillRect(0, y, A, h);
  // boots: left half / right half, two-tone stripe
  // boots: 4 styles (Classic stripe, Speed diagonals, Power two-tone, Retro three stripes), soleplate + stud dots
  [y, h] = ROWS.boots; const bs = kit.bootStyle | 0; if (kit.boot) paintBoots(k, A, y, h, kit.boot); else {
  k.fillStyle = bs === 3 ? '#0d0d0d' : boots[0]; k.fillRect(0, y, A, h); k.fillStyle = boots[1];
  if (bs === 0) k.fillRect(0, y + h * 0.42, A, h * 0.14);
  else if (bs === 1) for (let i = -2; i < 12; i++) { k.beginPath(); k.moveTo(i * 48, y + h); k.lineTo(i * 48 + 18, y + h); k.lineTo(i * 48 + 58, y); k.lineTo(i * 48 + 40, y); k.fill(); }
  else if (bs === 2) k.fillRect(A / 2, y, A / 2, h * 0.8);
  else for (let j = 0; j < 3; j++) k.fillRect(0, y + h * (0.25 + j * 0.16), A, h * 0.07);
  k.fillStyle = '#0a0a0a'; k.fillRect(0, y + h - 7, A, 7); k.fillStyle = 'rgba(255,255,255,.55)'; for (let i = 6; i < A; i += 22) k.fillRect(i, y + h - 4, 6, 3);
  // studs patch (u < .1, mapped by the build's enhance_boots): light metallic gradient; Retro = black studs
  const sg = k.createLinearGradient(8, 0, 44, 0); sg.addColorStop(0, bs === 3 ? '#1b1b1b' : '#8f969e'); sg.addColorStop(1, bs === 3 ? '#3a3a3a' : '#e9edf1'); k.fillStyle = sg; k.fillRect(0, y, 52, h);
  // knit sock-collar patch (u .83-.86): plain boot colour with a fine rib
  const cx0 = Math.round(A * 0.83); k.fillStyle = bs === 3 ? '#0d0d0d' : boots[0]; k.fillRect(cx0, y, Math.round(A * 0.865) - cx0, h); k.fillStyle = 'rgba(0,0,0,.12)'; for (let j = y; j < y + h; j += 3) k.fillRect(cx0, j, Math.round(A * 0.865) - cx0, 1);
  // lace + tongue patch (u > .86): darker tongue in the boot colour, laces criss-crossing along the instep
  const lx = Math.round(A * 0.865); k.fillStyle = boots[0]; k.fillRect(lx, y, A - lx, h); k.fillStyle = 'rgba(0,0,0,.28)'; k.fillRect(lx, y, A - lx, h);
  k.strokeStyle = bs === 2 ? boots[1] : '#f4f4f4'; k.lineWidth = 2.2;
  for (let j = y + 5; j < y + h - 9; j += 6) { k.beginPath(); k.moveTo(lx + 10, j); k.lineTo(A - 10, j + 3); k.moveTo(lx + 10, j + 3); k.lineTo(A - 10, j); k.stroke(); }
  }
  const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 4; t.flipY = false;
  if (onBadge) kit.badge.img.addEventListener('load', () => { onBadge(); t.needsUpdate = true; }, { once: true });
  // ORM map (roughness in G, metalness in B) so a catalogue boot's finish (matte / gloss / metal) shows while the kit stays cloth
  if (kit.boot) {
    const F = bootFinish(kit.boot), oc = document.createElement('canvas'); oc.width = oc.height = 32; const ok = oc.getContext('2d');
    ok.fillStyle = 'rgb(0,199,0)'; ok.fillRect(0, 0, 32, 32);
    const [by, bh] = ROWS.boots; ok.fillStyle = `rgb(0,${Math.round(F.rough * 255)},${Math.round(F.metal * 255)})`; ok.fillRect(0, Math.floor(by / 16), 32, Math.ceil(bh / 16));
    const o = new THREE.CanvasTexture(oc); o.flipY = false; o.magFilter = THREE.NearestFilter; o.minFilter = THREE.NearestFilter; t.userData.orm = o;
  }
  return t;
}

// ---------------------------------------------------------------- character instance -----------
/** Gait variety: every third player (by seed) takes one of the alternative loops for a locomotion clip, spread evenly. */
export function variantFor(seed, alts) {
  if (!alts || !alts.length || seed % 3 !== 0) return null;
  return alts[Math.floor(seed / 3) % alts.length];
}

export class Character {
  /**
   * @param {object} o  { kit, skinColor, hairStyle (legacy HSN index), hairColor, body:{h,w,wing,leg}, seed, lod:0|1 }
   */
  constructor(o) {
    const A = characterAssets;
    this.group = new THREE.Group();
    this.inner = new THREE.Group(); this.inner.rotation.y = Math.PI / 2; // glb faces +Z; the game's facing vector is +X
    this.group.add(this.inner);
    this.blob = makeBlob(0.5); this.blob.material = this.blob.material.clone(); this.blob.material.opacity = 0.8; this.group.add(this.blob);
    this.model = cloneSkeleton(A.scene);
    this.inner.add(this.model);
    this.bones = {}; this.model.traverse(b => { if (b.isBone) this.bones[boneKey(b.name)] = b; });
    // skin: generated for the player's own tone (melanin from o.tone or the stored skinColor); without the generated set,
    // the nearest MakeHuman photo tinted toward the tone
    const want = new THREE.Color(o.skinColor || '#c68642'), lum = c => 0.299 * c.r + 0.587 * c.g + 0.114 * c.b, seed = o.seed || 0;
    const tone = o.tone || toneFromColor('#' + want.getHexString()), genKey = A.genSkin(tone.m, tone.h, tone.y);
    const skinKey = genKey || (lum(want) < 0.28 ? 'african' : (seed % 2 ? 'asian' : 'caucasian'));
    const avg = A.skinAvg[skinKey] || new THREE.Color(0.5, 0.4, 0.3), tint = new THREE.Color(Math.min(1.6, want.r / avg.r), Math.min(1.6, want.g / avg.g), Math.min(1.6, want.b / avg.b));
    // player detail: 0 plain, 1 + fabric/skin normals, 2+ skin gets a warm sheen (cheap subsurface look)
    const det = o.detail ?? 2, sn = det >= 1 && A.tex[skinKey] ? A.skinNormal(skinKey) : null;
    const skinMap = A.skinVariant(skinKey, { beard: o.beard | 0, hairColor: o.hairColor, gloves: o.gloves || null, acc: o.acc || null, tint: A.tex[skinKey] && !genKey ? tint : null });
    const skinOpts = { map: skinMap || null, color: genKey ? new THREE.Color(1, 1, 1) : A.tex[skinKey] ? tint : want, roughness: det >= 2 ? 0.55 : 0.62, normalMap: sn, normalScale: new THREE.Vector2(0.35, 0.35) };
    this.skinMat = det >= 2 ? new THREE.MeshPhysicalMaterial({ ...skinOpts, sheen: 0.16, sheenRoughness: 0.6, sheenColor: new THREE.Color('#b98a7a') }) : new THREE.MeshStandardMaterial(skinOpts);
    this.kitMat = new THREE.MeshStandardMaterial({ map: o.kit, roughness: 0.78, metalness: 0, side: THREE.DoubleSide, normalMap: det >= 1 ? A.kitNormal() : null, normalScale: new THREE.Vector2(0.28, 0.28) });
    if (o.kit) o.kit.wrapS = THREE.RepeatWrapping;
    if (o.kit && o.kit.userData.orm) { this.kitMat.roughnessMap = o.kit.userData.orm; this.kitMat.metalnessMap = o.kit.userData.orm; this.kitMat.roughness = 1; this.kitMat.metalness = 1; }
    this.eyeMat = new THREE.MeshStandardMaterial({ map: A.tex.eyes || null, roughness: 0.25 });
    this.hairMat = new THREE.MeshStandardMaterial({ map: A.tex.hair || null, color: o.hairColor || '#14100c', roughness: 0.6, alphaTest: 0.45, side: THREE.DoubleSide });
    const mats = { Skin: this.skinMat, Kit: this.kitMat, Eyes: this.eyeMat, Hair: this.hairMat };
    this.lodGroups = { Body: [], Body_LOD1: [], Body_LOD2: [] }; this.hair = {}; this.hairLod = {}; this.morphMeshes = [];
    this.model.traverse(m => {
      if (!m.isMesh) return;
      m.material = mats[m.material.name] || this.kitMat;
      let p = m; while (p && !/^(Body|hair_|hairlod_)/.test(p.name)) p = p.parent;
      const n = p ? p.name : 'Body', key = n.startsWith('Body_LOD1') ? 'Body_LOD1' : n.startsWith('Body_LOD2') ? 'Body_LOD2' : /^hair(lod)?_/.test(n) ? n.replace(/_\d+$/, '').replace(/\.?\d{3}$/, '') : 'Body';  // loader turns 'x.001' into 'x001'
      if (key.startsWith('hairlod_')) (this.hairLod['hair_' + key.slice(8)] = this.hairLod['hair_' + key.slice(8)] || []).push(m);
      else if (key.startsWith('hair_')) (this.hair[key] = this.hair[key] || []).push(m);
      else this.lodGroups[key].push(m);
      if (m.morphTargetDictionary) this.morphMeshes.push(m);
    });
    // face shape follows the skin choice, with a little seeded mixing for variety
    const race = { african: 0, asian: 0, caucasian: 0 }; race[skinKey] = 0.65 + ((seed * 37) % 30) / 100; race[SKINS[(SKINS.indexOf(skinKey) + 1 + (seed % 2)) % 3]] = ((seed * 53) % 35) / 100;
    this.race = race;
    this.setHair(o.hairStyle);
    this.face = o.face || null; this.setBody(o.body);
    this.lod = -1; this.setLOD(o.lod === 1 || o.lod === 2 ? o.lod : 0);
    // animation
    this.jointRig = makeJointRig(this.bones, this.model);  // bind pose: correctives measure each joint beyond it
    this.mixer = new THREE.AnimationMixer(this.model);
    this.springs = new SpringSet(this.bones, ['Head', 'LeftArm', 'RightArm', 'LeftForeArm', 'RightForeArm'], 0.3, 5);  // follow-through
    this.fingerCurl = (((seed * 13) % 9) - 4) * 0.02;  // per-player hand shape: up to +-4.6 degrees more or less curl
    this.fingerBones = Object.keys(this.bones).filter(n => /Hand(Index|Middle|Ring|Pinky)[12]$/.test(n)).map(n => this.bones[n]);
    this.loco = LOCO.filter(([name]) => A.clips[name]).map(([name, speed, dir]) => { let cn = name, cs = speed; const v = variantFor(seed, VARIANTS[name]); if (v && A.clips[v[0]]) { cn = v[0]; cs = v[1]; }  // a third of players run with a variant gait
      const a = this.mixer.clipAction(A.clips[cn]); a.play(); a.setEffectiveWeight(name === 'idle' ? 1 : 0); return { name: cn, speed: cs, dir: dir || 'f', a, w: name === 'idle' ? 1 : 0, target: 0 }; });
    this.sets = {}; for (const l of this.loco) if (l.speed) (this.sets[l.dir] = this.sets[l.dir] || []).push(l);  // direction sets, each sorted by speed
    this.gait = o.phase == null ? Math.random() : o.phase % 1; this.loco.forEach(l => { if (l.speed) l.a.timeScale = 0; });
    this.yawPrev = null; this.speedPrev = 0; this.lean = 0; this.pitch = 0; this.fwdSm = 0; this.latSm = 0; this.ikS = {}; this.reachS = {};
    this.seed = o.seed || 0; this.wear = { log: new StainLog(), sweat: 0, n: (o.seed || 0) * 31, soak: 0, rough: this.kitMat.roughness, ns: this.kitMat.normalScale.x };  // kit wear over the match
    this.current = null; this.currentName = ''; this.currentUntil = 0; this.holdName = ''; this.t = 0;
    this.speedSm = 0; this.lastActCode = 0; this.lastActAge = 1e9;
  }
  /** 0 full (~14k tris), 1 mid (~3.9k + 900-tri hair), 2 far (~1.6k + 900-tri hair). Old glbs without LOD2 / hair LODs fall back. */
  setLOD(level) {
    if (!this.lodGroups.Body_LOD2.length && level === 2) level = 1;
    if (this.lod === level) return; this.lod = level;
    if (this.springs) this.springs.reset();  // a lagged pose from the old detail level must not carry over
    for (const m of this.lodGroups.Body) { m.visible = level === 0; m.castShadow = level === 0; }
    for (const m of this.lodGroups.Body_LOD1) { m.visible = level === 1; m.castShadow = false; }
    for (const m of this.lodGroups.Body_LOD2) { m.visible = level === 2; m.castShadow = false; }
    this.showHair();
  }
  setHair(style) { let n = style == null ? 'short02' : HAIR_MAP[style % HAIR_MAP.length]; if (!this.hair['hair_' + n] && HAIR_FALLBACK[n]) n = HAIR_FALLBACK[n]; this.hairName = 'hair_' + n; this.showHair(); }
  showHair() {
    const low = this.lod > 0 && this.hairLod[this.hairName];
    for (const [k, ms] of Object.entries(this.hair)) for (const m of ms) m.visible = !low && k === this.hairName;
    for (const [k, ms] of Object.entries(this.hairLod)) for (const m of ms) m.visible = !!low && k === this.hairName;
  }
  setBody(b) {
    const A = b && b.arch != null && ARCH[b.arch | 0] || null;  // one of the 15 archetypes, sliders adjust on top
    const { w = .5, wing = .5 } = b || {}, h = b && b.h != null ? (A ? (b.h + A.h) / 2 : b.h) : (A ? A.h : .5);
    const inf = { slim: Math.max(0, .5 - w) * 1.6, heavy: Math.max(0, w - .5) * 1.1, muscular: Math.max(0, wing - .45) * 0.55, ...this.race };  // athletes, not bodybuilders: the muscular morph tops out at ~0.3
    if (A) for (const k in A.w) inf[k] = Math.min(1, (inf[k] || 0) + A.w[k]);
    // face shape from the editor sliders / world player (0..1, .5 = neutral)
    const F = this.face, fv = k => F && F[k] != null ? (F[k] - 0.5) * 2 : 0;
    Object.assign(inf, { f_nose: fv('nose') * 0.55, f_nosew: fv('nosew') * 0.6, f_eyes: fv('eyeS') * 0.6, f_brow: fv('brow') * 0.8, f_jaw: fv('jaw') * 0.7, f_lips: fv('lip') * 0.8, f_ears: fv('ear') * 0.7 });
    for (const m of this.morphMeshes) for (const [k, i] of Object.entries(m.morphTargetDictionary)) m.morphTargetInfluences[i] = inf[k] || 0;
    const H = 0.95 + 0.1 * h; this.inner.scale.setScalar(H);
    this.group.userData.hipsScale = H;
  }
  /** Play a one-shot action clip layered over locomotion. */
  play(name, { fade = 0.08, hold = false, speed = 1 } = {}) {
    const clip = characterAssets.clips[name]; if (!clip) return;
    if (this.current) this.current.fadeOut(fade);
    const a = this.mixer.clipAction(clip); a.reset(); a.setLoop(hold && !/^gk_(dive|tip)/.test(name) && !CELEB.test(name) ? THREE.LoopRepeat : THREE.LoopOnce, Infinity);  // dives, tip-overs and celebrations play once and hold the last pose (celebrations keep the actor's steps, so a loop would snap back)
    a.clampWhenFinished = true; a.timeScale = speed;
    a.setEffectiveWeight(1); a.fadeIn(fade).play();
    const ct = CONTACT[name] ?? (/^(shot|pass).*_L$/.test(name) ? CONTACT[name.slice(0, -2)] : null);  // mirrored kicks share the contact time
    if (ct != null) a.time = Math.max(0, ct - 0.05);
    this.current = a; this.currentName = name; this.actStart = this.t; this.actDur = clip.duration / speed; this.currentUntil = hold ? Infinity : this.t + clip.duration / speed - fade;
  }
  stopAction(fade = 0.15) { if (this.current) { this.current.fadeOut(fade); this.current = null; this.currentName = ''; this.currentUntil = 0; } }
  /**
   * d = [x, y, fx, fy, speed, slide, dive, dy, actCode, actAge]; ctx = { cel, ball:[x,y,z], gk, ref, mgr, lying, sit, dt, holdClip }
   */
  update(d, ctx) {
    const dt = ctx.dt || 0.016; this.t += dt;
    const G = this.group;
    if (ctx.camDist != null) { const L = ctx.lodDist || 60, d = ctx.camDist, h = this.lod > 0 ? 0.92 : 1.08;  // 8% hysteresis: no flicker at the boundary
      this.setLOD(d > L * 1.9 * (this.lod === 2 ? 0.92 : 1.08) ? 2 : d > L * h ? 1 : 0); }
    // animation rate: far players update their skeleton every other frame
    if ((ctx.animRate || 1) > 1 && ctx.camDist != null && ctx.camDist > (ctx.lodDist || 60) * 0.7) { this.skip = (this.skip || 0) + 1; if (this.skip % ctx.animRate) { this.pendingDt = (this.pendingDt || 0) + dt; this.group.position.set(d[0], 0, d[1]); this.group.rotation.y = -Math.atan2(d[3], d[2]); return; } }
    const dtA = dt + (this.pendingDt || 0); this.pendingDt = 0;
    G.position.set(d[0], 0, d[1]); G.rotation.y = -Math.atan2(d[3], d[2]);
    // ---- decide the layered action
    const code = d[8] | 0, age = d[9] == null ? 1e9 : d[9];
    let want = '';
    if (ctx.lying) want = 'lying'; else if (ctx.sit) want = 'sit'; else if (ctx.mgr) want = 'manager_idle';
    else if (ctx.cel) want = ctx.celClip && characterAssets.clips[ctx.celClip] ? ctx.celClip : CELS[(ctx.celVariant || 0) % CELS.length];  // the director names the clip
    else if (d[5] && this.currentName !== 'tackle_slide') want = 'tackle_slide';
    else if (d[6]) { const k = d[14] | 0, C = characterAssets.clips, base = k === 1 && C.gk_dive_low_L ? 'gk_dive_low_' : k === 2 && C.gk_tip_L ? 'gk_tip_' : 'gk_dive_'; want = base + (d[7] >= 0 ? 'L' : 'R'); }  // low dive / high tip-over / full dive by the ball height
    else if (ctx.card) want = 'referee_card';
    else if (ctx.shield) want = 'shield'; else if (ctx.jockey) want = 'jockey';
    const hold = !!want && want !== 'tackle_slide';  // the slide plays through once (slide, then back up) even after the simulation's slide ends
    if (!want && code && (code !== this.lastActCode || age < this.lastActAge) && age < 0.3) { want = ACTIONS[code]; if ((d[10] & 4) && characterAssets.clips[want + '_L']) want += '_L';  // left-foot kick
      if (want === 'header' && ctx.ball && ctx.ball[2] > 2.0 && characterAssets.clips.header_jump) want = 'header_jump'; }  // above head height: jump for it
    this.lastActCode = code; this.lastActAge = age;
    if (want && want !== this.currentName) { this.play(want, { hold, fade: CELEB.test(want) ? 0.25 : hold ? 0.12 : 0.07, speed: CELEB.test(want) ? 1 : want === 'fall' ? 1.5 : 1.1 });
      if (ctx.replay) { /* a replay shows the slide again: no second stain */ } else if (want === 'tackle_slide') this.stain('slide', this.seed % 2 ? 'left' : 'right', ctx.wet); else if (/^gk_(dive|tip)/.test(want)) this.stain('dive', want.endsWith('_L') ? 'left' : 'right', ctx.wet); else if (want === 'fall') this.stain('fall', 'back', ctx.wet);
      if (ctx.ball && /^(shot|pass|header)/.test(want)) { this.kickAt = this.t + 0.075;  /* measured: the kicking foot is lowest and fastest 0.075 s after the clip starts */ this.kickLocal = (this.kickLocal || new THREE.Vector3()).set(d[16] ?? 0.6, (d[18] ?? 0) + 0.11, -(d[17] ?? 0)); this.kickTgt = this.kickTgt || new THREE.Vector3(); this.kickSide = want.endsWith('_L') ? 'L' : 'R'; this.kickWin = 0.07; this.kickIsTouch = false; } }  // kicking foot reaches the ball (stored relative to the body) at the clip's contact frame
    else if (!want && this.current && (this.currentUntil !== Infinity ? this.t >= this.currentUntil : true)) { if (this.currentName === 'fall') this.play('get_up', { fade: 0.2 }); else this.stopAction(CELEB.test(this.currentName) ? 0.35 : undefined); }  // celebrations carry their own steps: blend back slowly
    if (!this.current && characterAssets.clips.stop && this.speedSm > 4.2 && (d[4] || 0) < 1.2 && !ctx.gk) this.play(characterAssets.clips.stop2 && (this.t * 7 | 0) % 2 ? 'stop2' : 'stop', { fade: 0.1, speed: 1.1 });
    // a sharp change of direction at speed: play the plant-and-push turn clip (its own yaw was baked out; the root turns from the simulation)
    if (!this.current && characterAssets.clips.turn_L && this.speedSm > 3 && !ctx.gk && this.yawPrev != null && dt > 0) { let dy = Math.atan2(d[3], d[2]) - this.yawPrev; dy = Math.atan2(Math.sin(dy), Math.cos(dy)); if (Math.abs(dy) / dt > 2.4 && this.t - (this.lastTurn || -9) > 0.9) { this.lastTurn = this.t; this.play(dy > 0 ? 'turn_R' : 'turn_L', { fade: 0.16, speed: 1.15 }); } }  // longer blend: the turn clip's first pose is far from the run pose
    const tAge = d[12];
    if (tAge != null && tAge < 0.1 && this.lastTouch != null && tAge < this.lastTouch && (d[4] || 0) > 1.2 && characterAssets.clips.touch_R) {
      const side = (d[15] || 1) < 0 && characterAssets.clips.touch_L ? 'L' : 'R', key = 'touch' + side;
      if (!this[key]) { const c = THREE.AnimationUtils.makeClipAdditive(characterAssets.clips['touch_' + side].clone()); this[key] = this.mixer.clipAction(c); this[key].blendMode = THREE.AdditiveAnimationBlendMode; this[key].setLoop(THREE.LoopOnce, 1); }
      this[key].reset(); this[key].setEffectiveWeight(0.85); this[key].timeScale = Math.min(1.6, 0.9 + (d[4] || 0) * 0.08); this[key].play();
      if (ctx.ball) { this.kickAt = this.t + 0.12; this.kickLocal = (this.kickLocal || new THREE.Vector3()).set(Math.min(0.45, d[16] ?? 0.4), (d[18] ?? 0) + 0.11, -(d[17] ?? 0)); this.kickTgt = this.kickTgt || new THREE.Vector3(); this.kickSide = side; this.kickWin = 0.1; this.kickIsTouch = true; }  // the touching foot reaches toward the ball
    }
    // calling for the ball: a short additive point
    const callClip = characterAssets.clips.call_ball || characterAssets.clips.celebrate_point;
    if ((d[10] & 8) && !this.pointOn && callClip) { this.pointOn = true; if (!this.pointA) { const c = THREE.AnimationUtils.makeClipAdditive(THREE.AnimationUtils.subclip(callClip, 'point_add', 0, 18, 30)); this.pointA = this.mixer.clipAction(c); this.pointA.blendMode = THREE.AdditiveAnimationBlendMode; this.pointA.setLoop(THREE.LoopOnce, 1); } this.pointA.reset(); this.pointA.setEffectiveWeight(0.7); this.pointA.play(); }
    else if (!(d[10] & 8)) this.pointOn = false;
    // a goal run-off with the arms spread like wings: an arms-only clip at a high weight outweighs the sprint's arm swing
    const RA = characterAssets.clips.run_arms;
    if (RA && (ctx.celRun || this.runArms)) {
      if (!this.runArms) { this.runArms = this.mixer.clipAction(RA); this.runArms.setLoop(THREE.LoopPingPong, Infinity);  /* back and forth: no seam */ this.runArms.play(); this.runArmsW = 0; }
      this.runArmsW += ((ctx.celRun ? 12 : 0) - this.runArmsW) * Math.min(1, dt * 4); this.runArms.setEffectiveWeight(this.runArmsW);
      if (!ctx.celRun && this.runArmsW < 0.05) { this.runArms.stop(); this.runArms = null; }
    }
    this.lastTouch = tAge;
    // ---- locomotion: one shared gait phase, cycles kept in step (left-foot touchdown aligned) and
    // advanced at the rate that makes the planted foot match the ground speed (no foot sliding)
    const sp = d[4] || 0; this.speedSm += (sp - this.speedSm) * Math.min(1, dt * 12);
    // travel direction in the body frame (d[13] forward, d[11] to the left): forward, back-pedal and side-step sets
    const fw = d[13] == null ? sp : d[13], lt = d[11] || 0; this.fwdSm += (fw - this.fwdSm) * Math.min(1, dt * 10); this.latSm += (lt - this.latSm) * Math.min(1, dt * 10);
    const actW = this.current ? this.current.getEffectiveWeight() : 0, locoW = 1 - Math.min(1, actW);
    const s = this.speedSm, dirW = this._dirW || (this._dirW = {});
    { // the two available directions either side of the travel angle share the weight (diagonals only at jog pace)
      for (const k in dirW) dirW[k] = 0;
      const th = Math.atan2(this.latSm, this.fwdSm) * 180 / Math.PI, gk = ctx.gk && this.sets.gl && this.sets.gr, diag = s > 1.3 && s < 4.6;
      let lo = null, hi = null, dlo = 1e9, dhi = 1e9;
      for (const k in DIR_ANGLE) { const set = gk && (k === 'l' || k === 'r') ? 'g' + k : k; if (!this.sets[set] || (k.length === 2 && !diag)) continue;
        const dd = ((th - DIR_ANGLE[k] + 540) % 360) - 180;  // signed angle from this direction to the travel direction
        if (dd >= 0 && dd < dlo) { dlo = dd; lo = set; } if (dd <= 0 && -dd < dhi) { dhi = -dd; hi = set; } }
      if (lo && hi && lo !== hi) { dirW[lo] = dhi / (dlo + dhi); dirW[hi] = dlo / (dlo + dhi); } else if (lo || hi) dirW[lo || hi] = 1; }
    // idle share from the forward ladder (idle -> slowest loop); each direction set then blends its own ladder by speed
    const F = this.sets.f || [], s0 = F.length ? F[0].speed : 1, idleW = s < s0 ? 1 - s / s0 : 0, mv = 1 - idleW;
    for (const l of this.loco) l.target = l.speed ? 0 : idleW;
    for (const k in this.sets) { const S = this.sets[k], w = (dirW[k] || 0) * mv; if (!w) continue; let i = 0; while (i < S.length - 1 && s > S[i + 1].speed) i++;
      const lo = S[i].speed, hi = S[Math.min(i + 1, S.length - 1)].speed, f = hi > lo && s > lo ? Math.min(1, (s - lo) / (hi - lo)) : 0;
      S[i].target += w * (1 - f); if (f) S[i + 1].target += w * f; }
    // blended planted-foot speed = F * sum(w_c * cycleLength_c), so the shared cycle rate is F = s / sum(...)
    let cyc = 0, wsum = 0;
    for (const l of this.loco) { l.w += (l.target - l.w) * Math.min(1, dt * 10); l.a.setEffectiveWeight(l.w * locoW); if (l.speed) { cyc += l.w * l.speed * l.a.getClip().duration; wsum += l.w; } }
    this.gait = (this.gait + dtA * (wsum > 0 ? s / Math.max(cyc, 0.05 * wsum) : 0)) % 1;
    for (const l of this.loco) if (l.speed) l.a.time = ((this.gait + (LOCO_PHASE[l.name] || 0)) % 1) * l.a.getClip().duration;
    // lean into turns (roll) and into acceleration (pitch), pivoting at the feet
    const yaw = Math.atan2(d[3], d[2]);
    if (this.yawPrev != null && dtA > 0) {
      let dy = yaw - this.yawPrev; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
      const roll = Math.max(-0.22, Math.min(0.22, (dy / dtA) * s * 0.018)), acc = (s - this.speedPrev) / dtA;
      this.lean += (roll - this.lean) * Math.min(1, dt * 6); this.pitch += (Math.max(-0.12, Math.min(0.14, acc * 0.012)) - this.pitch) * Math.min(1, dt * 5);
    }
    this.yawPrev = yaw; this.speedPrev = s;
    const spin = this.currentName === 'skill_roulette' ? -2 * Math.PI * Math.min(1, (this.t - this.actStart) / (this.actDur || 1)) : 0;  // roulette: full turn on the ball
    _e.set(this.pitch * locoW, Math.PI / 2 + spin, -this.lean * locoW, 'YXZ'); this.inner.quaternion.setFromEuler(_e);
    // GK stance when idle
    if (ctx.gk && this.loco[0]) { const gk = this.gkIdle || (this.gkIdle = (() => { const a = this.mixer.clipAction(characterAssets.clips.gk_idle); a.play(); a.setEffectiveWeight(0); return a; })()); const w = this.loco[0].w * locoW; gk.setEffectiveWeight(w); this.loco[0].a.setEffectiveWeight(0); }
    // three's mixer only writes a bone when its mixed value changes, so clips with constant channels
    // would leave last frame's look-at on Spine2/Neck/Head and it would accumulate (twisted heads,
    // arms behind the body). Restore the pure animated pose first, then re-apply the look-at.
    if (this._look) for (const [b, q] of this._look) b.quaternion.copy(q);
    this.mixer.update(dtA);
    // (arms, hands and finger roots too: arm balance, contact IK and finger curl also layer on top of the animated pose)
    if (!this._look) this._look = ['Spine2', 'Neck', 'Head', 'LeftUpLeg', 'LeftLeg', 'LeftFoot', 'RightUpLeg', 'RightLeg', 'RightFoot', 'LeftArm', 'RightArm', 'LeftForeArm', 'RightForeArm', 'LeftHand', 'RightHand',
      ...Object.keys(this.bones).filter(n => /Hand(Index|Middle|Ring|Pinky)[12]$/.test(n))].filter(n => this.bones[n]).map(n => [this.bones[n], new THREE.Quaternion()]);
    for (const [b, q] of this._look) q.copy(b.quaternion);
    // ---- foot locking: the planted foot stays where it touched down (two-bone leg IK), measured as slide per frame
    if (characterAssets.ik !== false && ctx.ik !== false && this.lod < 2 && !ctx.lying && !ctx.sit && !ctx.mgr && !(ctx.cel && FLIGHT.test(this.currentName)) && !d[5] && !d[6] && this.currentName !== 'fall' && this.currentName !== 'get_up' && this.currentName !== 'tackle_slide') this.footIK(dt); else this.ikOff();
    if (this.kickTgt && this.lod < 2) this.kickIK(dt);
    if (characterAssets.snap && this.lod < 2) this.snapStat(dt);
    // ---- head look-at the ball (after the mixer so it layers on top)
    if (ctx.ball && this.bones.Head && !ctx.lying) {
      let da = Math.atan2(ctx.ball[1] - d[1], ctx.ball[0] - d[0]) - Math.atan2(d[3], d[2]); da = Math.atan2(Math.sin(da), Math.cos(da));
      const yaw = Math.max(-1.2, Math.min(1.2, -da)) * 0.85;  // spread over spine, neck and head
      for (const [b, k] of [['Spine2', 0.2], ['Neck', 0.3], ['Head', 0.5]]) if (this.bones[b]) this.bones[b].quaternion.multiply(_q.setFromAxisAngle(_yAxis, yaw * k));
    }
    // ---- hands, balance and follow-through (near players)
    const near = ctx.camDist == null || ctx.camDist < (ctx.lodDist || 60) * 0.7;
    if (this.lod === 0 && near) {
      if (this.fingerCurl) for (const b of this.fingerBones) b.quaternion.multiply(_q.setFromAxisAngle(_xAxis, this.fingerCurl));
      this.armBalance(d);
    }
    if (this.lod <= 1 && near) this.springs.apply(dtA); else this.springs.reset();
    if (ctx.cel && ctx.partner && ctx.partner.ch && this.lod <= 1 && near) this.reachPartner(ctx, dtA); else for (const k in this.reachS) this.reachS[k].w = 0;
    // ---- corrective shapes from the final joint angles (near players only; LOD0 carries the corr_* targets)
    if (characterAssets.correctives !== false && this.lod === 0 && near) { applyCorrectives(this.lodGroups.Body, correctiveWeights(jointAngles(this.jointRig))); this.corrOn = true; }
    else if (this.corrOn) { applyCorrectives(this.lodGroups.Body, correctiveWeights({})); this.corrOn = false; }  // no stale bulges on mid-distance players
    // ---- kit: soaks in the rain over about a minute (darker, glossier), sweat as the match goes on, folds deepen as hips and shoulders bend
    if (characterAssets.wear !== false) {
      const W_ = this.wear; W_.soak += ((ctx.wet ? 1 : 0) - W_.soak) * Math.min(1, dt * 0.02);
      this.kitMat.color.setScalar(1 - 0.2 * W_.soak); this.kitMat.roughness = W_.rough * (1 - 0.3 * W_.soak);
      if (ctx.sweat != null) this.sweat(ctx.sweat);
      if (this.lod === 0 && near && this.jointRig) { const a = jointAngles(this.jointRig), bend = Math.min(1, Math.max(a.hip_L || 0, a.hip_R || 0, a.shoulder_L || 0, a.shoulder_R || 0) / 90); this.kitMat.normalScale.setScalar(W_.ns * (1 + 1.2 * bend)); }
    }
  }
  /** Celebration contact with a team-mate (ctx.partner = { ch: Character, kind }): 'hug' puts the hands on top of the
   *  partner's shoulders, 'hold' on his sides below them, 'five' the slapping hand's palm on the shared slap point. A
   *  hand is pulled in only while the clip itself brings it near the target (within 0.6 m, fully within 0.35 m), eased over
   *  0.2 s, so the captured motion decides when the contact happens and IK makes it land. */
  reachPartner(ctx, dt) {
    const { ch, kind } = ctx.partner, B = this.bones, O = ch.bones, C = characterAssets.contact || (characterAssets.contact = { sum: 0, n: 0, max: 0 });
    if (!O.LeftArm || !O.RightArm || !B.LeftArm) return;
    this.model.updateMatrixWorld(true); ch.model.updateMatrixWorld(true);
    let five = null;
    if (kind === 'five') {  // the slapping side: whichever hand the clip has higher above its shoulder (same rule on both players)
      const up = (bs, sd) => bs[sd + 'Hand'].getWorldPosition(_rh).y - bs[sd + 'Arm'].getWorldPosition(_rs).y;
      const mine = up(B, 'Left') > up(B, 'Right') ? 'Left' : 'Right', theirs = up(O, 'Left') > up(O, 'Right') ? 'Left' : 'Right';
      B[mine + 'Arm'].getWorldPosition(_rs); O[theirs + 'Arm'].getWorldPosition(_ro); fivePoint(_rs, _ro, _rm);
      _rq.set(_rs.x - _rm.x, 0, _rs.z - _rm.z).normalize();  // palms meet at the point: each wrist stops a hand's length short
      _rm.addScaledVector(_rq, 0.06).y -= 0.06; five = mine;
    }
    for (const side of SIDES) {
      const arm = B[side + 'Arm'], fore = B[side + 'ForeArm'], hand = B[side + 'Hand']; if (!arm || !fore || !hand) continue;
      const S = this.reachS[side] || (this.reachS[side] = { w: 0, tgt: new THREE.Vector3() });
      arm.getWorldPosition(_rs); hand.getWorldPosition(_rh);
      if (kind === 'five') { if (side === five) S.tgt.copy(_rm); }
      else {  // the partner's shoulder nearer to this shoulder (facing each other: my right meets their left)
        O.LeftArm.getWorldPosition(_ro); O.RightArm.getWorldPosition(_rq);
        const sh = _ro.distanceToSquared(_rs) < _rq.distanceToSquared(_rs) ? _ro : _rq;
        this.group.getWorldPosition(_rm); shoulderTarget(sh, _rm, S.tgt, kind === 'hold' ? -0.04 : 0.05, kind === 'hold' ? -0.16 : 0.06);
      }
      const reach = arm.getWorldPosition(_rs).distanceTo(fore.getWorldPosition(_ro)) + _ro.distanceTo(_rh);
      const dist = _rh.distanceTo(S.tgt), want = (kind === 'five' && side !== five) || _rs.distanceTo(S.tgt) > reach * 1.05 ? 0 : Math.max(0, Math.min(1, (0.6 - dist) / 0.25));
      S.w += (want - S.w) * Math.min(1, dt / 0.2);
      if (C.trace) C.trace.push([side[0], +dist.toFixed(3), +want.toFixed(2), +S.w.toFixed(2)]);
      if (S.w < 0.01) continue;
      const gap = reachHand(arm, fore, hand, S.tgt, S.w);
      if (S.w > 0.95) { C.sum += gap; C.n++; if (gap > C.max) C.max = gap; }
    }
  }
  /** Grass (or mud on a wet pitch) where a contact marks the kit (kind 'slide' | 'dive' | 'fall', side 'left' | 'right'),
   *  painted as scuffs into this player's own kit texture; src/render3d/kitwear.js decides where and how much. */
  stain(kind, side, wet) {
    const img = this.kitMat.map && this.kitMat.map.image; if (!img || !img.getContext || characterAssets.wear === false) return;
    const k = img.getContext('2d'), W = img.width, H = img.height, col = wet ? '86,64,42' : '74,104,46';
    let r = (this.wear.n = (this.wear.n + 7919) >>> 0) || 1; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
    for (const s of this.wear.log.add(stainStamps(kind, side, this.wear.n))) {
      if (s.a < 0.01) continue;
      for (let b = 0; b < 7; b++) {  // a scuffed patch: a few soft blobs, not one smooth oval
        const bu = s.u + (rnd() - 0.5) * s.ru * 1.4, cy = (1 - (s.v + (rnd() - 0.5) * s.rv * 1.2)) * H, rx = s.ru * W * (0.3 + 0.4 * rnd()), ry = s.rv * H * (0.3 + 0.4 * rnd()), R = Math.max(rx, ry);
        for (const du of [-1, 0, 1]) {  // torso and shorts wrap round the body
          const cx = (bu + du) * W; if (cx + R < 0 || cx - R > W) continue;
          const g = k.createRadialGradient(0, 0, 0, 0, 0, 1); g.addColorStop(0, `rgba(${col},${(s.a * 0.75).toFixed(3)})`); g.addColorStop(1, `rgba(${col},0)`);
          k.save(); k.translate(cx, cy); k.scale(rx, ry); k.fillStyle = g; k.fillRect(-1, -1, 2, 2); k.restore();
        }
      }
    }
    this.kitMat.map.needsUpdate = true;
  }
  /** Sweat darkening on the shirt (level 0..0.9 from kitwear.sweatLevel), painted as the difference since last time. */
  sweat(level) {
    const img = this.kitMat.map && this.kitMat.map.image, d = level - this.wear.sweat; if (!img || !img.getContext || d < 0.04) return;
    const k = img.getContext('2d'), W = img.width, H = img.height; k.save(); k.globalCompositeOperation = 'multiply';
    for (const z of SWEAT_ZONES) for (const du of [-1, 0, 1]) {
      const cx = (z.u + du) * W, cy = (1 - z.v) * H; if (cx + z.ru * W < 0 || cx - z.ru * W > W) continue;
      const g = k.createRadialGradient(0, 0, 0, 0, 0, 1); g.addColorStop(0, `rgba(90,90,100,${(d * 0.5).toFixed(3)})`); g.addColorStop(1, 'rgba(90,90,100,0)');
      k.save(); k.translate(cx, cy); k.scale(z.ru * W, z.rv * H); k.fillStyle = g; k.fillRect(-1, -1, 2, 2); k.restore();
    }
    k.restore(); this.wear.sweat = level; this.kitMat.map.needsUpdate = true;
  }
  /** On a sharp cut the arm on the outside of the turn lifts away from the body for balance (up to 20 degrees, from the
   *  turn lean). Worked out in world space so it holds for any rig orientation. */
  armBalance(d) {
    _bfw.set(d[2], 0, d[3]); if (_bfw.lengthSq() < 1e-6) return; _bfw.normalize();
    if (!this.fwPrev) { this.fwPrev = _bfw.clone(); this.turnDir = new THREE.Vector3(); return; }
    this.turnDir.lerp(_bt.subVectors(_bfw, this.fwPrev), 0.25); this.fwPrev.copy(_bfw);
    const amt = Math.min(0.35, Math.abs(this.lean) * 1.6), B = this.bones;
    if (amt < 0.02 || this.turnDir.lengthSq() < 1e-8 || !B.LeftArm || !B.RightArm || !B.Hips) return;
    this.model.updateMatrixWorld(true); B.Hips.getWorldPosition(_bh);
    for (const arm of [B.LeftArm, B.RightArm]) {
      arm.getWorldPosition(_ba); const side = _bs.subVectors(_ba, _bh).setY(0);
      if (side.dot(this.turnDir) > 0) continue;  // inside arm: leave it
      side.normalize(); const sgn = _bc.crossVectors(_bfw, _down).dot(side) > 0 ? 1 : -1;  // rotating about forward: which way is outward
      _brw.setFromAxisAngle(_bfw, sgn * amt); arm.getWorldQuaternion(_bqw); arm.parent.getWorldQuaternion(_bqp);
      arm.quaternion.copy(_bqp.invert().multiply(_brw).multiply(_bqw));
    }
  }
  /** Pull the kicking/touching foot to the recorded ball position around the contact frame (weight peaks at contact), and log the ball-foot gap there. */
  kickIK(dt) {
    const K = this.kickIsTouch ? (characterAssets.touch || (characterAssets.touch = { sum: 0, n: 0, max: 0 })) : (characterAssets.kick || (characterAssets.kick = { sum: 0, n: 0, max: 0 })); K.calls = (K.calls || 0) + 1;
    const dtc = this.t - this.kickAt, win = this.kickWin || 0.07; if (dtc > win + 0.05) { this.kickTgt = null; return; }
    const w = Math.max(0, 1 - Math.abs(dtc) / win); if (w <= 0) { K.early = (K.early || 0) + 1; return; }
    const B = this.bones, side = this.kickSide === 'L' ? 'Left' : 'Right', up = B[side + 'UpLeg'], lg = B[side + 'Leg'], ft = B[side + 'Foot'], toe = B[side + 'ToeBase']; if (!up || !lg || !ft) return;
    this.group.updateWorldMatrix(true, false); this.kickTgt.copy(this.kickLocal); this.group.localToWorld(this.kickTgt);  // body-relative strike point -> world, at this frame's position
    B.Hips.updateWorldMatrix(true, true); up.getWorldPosition(_hip); lg.getWorldPosition(_knee); ft.getWorldPosition(_ank); (toe || ft).getWorldPosition(_a3);
    // the ball meets the instep: aim the ankle so the mid-foot point lands on the ball
    _kOff.subVectors(_a3, _ank).multiplyScalar(0.5); _tgt.copy(this.kickTgt).sub(_kOff); _tgt.y = Math.max(_tgt.y, 0.06);
    const gap = _a3.copy(_ank).add(_kOff).distanceTo(this.kickTgt), reach = _ank.distanceTo(_tgt); K.inWin = (K.inWin || 0) + 1; K.reachSum = (K.reachSum || 0) + reach;
    if (reach > 0.6) { K.far = (K.far || 0) + 1; if (Math.abs(dtc) < dt) { K.sumRaw = (K.sumRaw || 0) + gap; K.nRaw = (K.nRaw || 0) + 1; } return; }
    const atContact = Math.abs(dtc) < dt;
    if (atContact) { K.sum += gap; K.n++; if (gap > K.max) K.max = gap; }
    _tgt.lerp(_ank, 1 - w); twoBone(up, lg, ft, _hip, _knee, _ank, _tgt);
    if (atContact) { ft.getWorldPosition(_ank); const g2 = _ank.add(_kOff).distanceTo(this.kickTgt); K.sumAfter = (K.sumAfter || 0) + g2; }
  }
  /** Angular change per frame of a few key bones (deg at 60 Hz), to catch snapping transitions. */
  snapStat(dt) {
    const S = characterAssets.snap; this._sq = this._sq || {};
    for (const n of ['Hips', 'Spine', 'LeftUpLeg', 'RightUpLeg', 'LeftArm', 'RightArm']) { const b = this.bones[n]; if (!b) continue; const q = this._sq[n]; if (q) { const a = 2 * Math.acos(Math.min(1, Math.abs(q.dot(b.quaternion)))) * 180 / Math.PI * (dt > 0 ? (1 / 60) / dt : 1); S.sum += a; S.n++; if (a > S.max) { S.max = a; S.maxAt = n + ':' + (this.currentName || 'loco'); } } (this._sq[n] = this._sq[n] || new THREE.Quaternion()).copy(b.quaternion); }
  }
  ikOff() { for (const k in this.ikS) { const S = this.ikS[k]; S.on = false; S.w = 0; S.prev = null; } }
  /** Pin each planted foot (ankle low and not moving vertically) to the pitch point where it touched down; release when the
   *  animation lifts the foot or the pin gets out of reach. Correction weight fades both ways so there are no pops. */
  footIK(dt) {
    const B = this.bones, hips = B.Hips; if (!hips || !B.LeftUpLeg) return;
    hips.updateWorldMatrix(true, true);
    const A = characterAssets.slide || (characterAssets.slide = { sum: 0, n: 0, max: 0, corr: 0 }), gy = this.group.position.y;
    for (const side of SIDES) {
      const up = B[side + 'UpLeg'], lg = B[side + 'Leg'], ft = B[side + 'Foot']; if (!up || !lg || !ft) continue;
      const S = this.ikS[side] || (this.ikS[side] = { lock: new THREE.Vector3(), on: false, w: 0, lo: 0.12, h: null, prev: null });
      up.getWorldPosition(_hip); lg.getWorldPosition(_knee); ft.getWorldPosition(_ank);
      const h = _ank.y - gy, vh = S.h == null || dt <= 0 ? 0 : (h - S.h) / dt; S.h = h;
      S.lo = Math.min(S.lo + dt * 0.03, h);  // adaptive ground level: the lowest ankle height seen lately
      const low = h < S.lo + 0.06 && Math.abs(vh) < 1.0;
      if (low && !S.on) { S.on = true; S.lock.copy(_ank); }
      const reach = S.on ? Math.hypot(S.lock.x - _ank.x, S.lock.z - _ank.z) : 0;
      if (S.on && (!low || reach > 0.3)) S.on = false;
      S.w += ((S.on ? 1 : 0) - S.w) * Math.min(1, dt * (S.on ? 40 : 12));
      if (S.w > 0.01 && characterAssets.ik !== 'measure') {
        _tgt.set(_ank.x + (S.lock.x - _ank.x) * S.w, _ank.y, _ank.z + (S.lock.z - _ank.z) * S.w); A.corr += reach * S.w;
        twoBone(up, lg, ft, _hip, _knee, _ank, _tgt); ft.getWorldPosition(_ank);
      }
      if (S.on && S.prev) { const sl = Math.hypot(_ank.x - S.prev.x, _ank.z - S.prev.z); A.sum += sl; A.n++; if (sl > A.max) A.max = sl; }
      if (S.on) (S.prev || (S.prev = new THREE.Vector3())).copy(_ank); else S.prev = null;
    }
  }
  dispose() { this.blob.material.dispose(); for (const m of [this.skinMat, this.kitMat, this.eyeMat, this.hairMat]) m.dispose(); this.mixer.stopAllAction(); }
}
const _xAxis = new THREE.Vector3(1, 0, 0), _down = new THREE.Vector3(0, -1, 0), _bfw = new THREE.Vector3(), _bt = new THREE.Vector3(), _bh = new THREE.Vector3(), _ba = new THREE.Vector3(), _bs = new THREE.Vector3(), _bc = new THREE.Vector3(), _brw = new THREE.Quaternion(), _bqw = new THREE.Quaternion(), _bqp = new THREE.Quaternion();  // arm balance
const _q = new THREE.Quaternion(), _yAxis = new THREE.Vector3(0, 1, 0), _e = new THREE.Euler(), SIDES = ['Left', 'Right'];
const _hip = new THREE.Vector3(), _knee = new THREE.Vector3(), _ank = new THREE.Vector3(), _tgt = new THREE.Vector3(), _a3 = new THREE.Vector3(), _kOff = new THREE.Vector3();
const _rs = new THREE.Vector3(), _rh = new THREE.Vector3(), _ro = new THREE.Vector3(), _rm = new THREE.Vector3(), _rq = new THREE.Vector3();  // celebration contact
