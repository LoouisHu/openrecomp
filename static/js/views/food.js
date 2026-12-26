/**
 * Food: date bar, daily macros, and four sub-tabs: Log (what you usually eat, quick add, meal slots), Fill Protein Gap,
 * Saved Meals and the Food Library. All requests carry the selected local day (?date=).
 */
import { addDays, del, get, hour, isDay, patch, post, qs, today } from '../api.js';
import {
  amountText,
  bar,
  busy,
  card,
  confirmTap,
  dateDay,
  debounce,
  empty,
  field,
  fmt,
  h,
  icon,
  numVal,
  openSheet,
  plural,
  relDay,
  segmented,
  slotForHour,
  SLOT_LABELS,
  SLOTS,
  toast,
  unitInput,
  buzz,
} from '../dom.js';
import { amountWords, hasAll, parseMeal, servingsFor } from '../meal-text.js';

const TABS = [
  { id: 'log', label: 'Log', icon: 'list' },
  { id: 'gap', label: 'Protein gap', icon: 'target' },
  { id: 'meals', label: 'Saved meals', icon: 'book' },
  { id: 'library', label: 'Library', icon: 'grid' },
];
const CATEGORIES = [
  ['meat_protein', 'Meat & protein'],
  ['dairy', 'Dairy & eggs'],
  ['produce', 'Produce'],
  ['pantry', 'Pantry'],
  ['supplements', 'Supplements'],
  ['other', 'Other'],
];
const SERVING_PRESETS = [0.5, 1, 1.5, 2];
const ADD_MODE_KEY = 'recomp.addMode';
const r1 = (n) => Math.round(n * 10) / 10;
const MACROS = ['kcal', 'proteinG', 'carbsG', 'fatG'];

/** Per-serving macros of a logged entry (entries store totals). */
const perServing = (e) => {
  const s = e.servings || 1;
  return { kcal: r1(e.kcal / s), proteinG: r1(e.proteinG / s), carbsG: r1(e.carbsG / s), fatG: r1(e.fatG / s) };
};
const macroText = (m) => `${fmt(m.kcal)} kcal · C ${fmt(m.carbsG, 1)} · F ${fmt(m.fatG, 1)}`;
/** Library categories in the order the common foods are listed. */
const STARTER_GROUPS = [['meat_protein', 'Meat, fish & protein'], ['dairy', 'Dairy & eggs'], ['pantry', 'Bread, grains & cupboard'], ['produce', 'Fruit, vegetables & potatoes'], ['supplements', 'Shakes']];
const servText = (n) => `${fmt(n, 2)}×`;
/** "225 g · 52.5 g P · 248 kcal" for that many servings of a food. */
const foodLine = (f, servings) => `${amountText(f, servings)} · ${fmt(f.proteinG * servings, 1)} g P · ${fmt(f.kcal * servings)} kcal`;

function select(options, value, props = {}) {
  const el = h(
    'select',
    props,
    options.map(([v, label]) => h('option', { value: v }, label)),
  );
  el.value = value;
  return el;
}
const slotOptions = SLOTS.map((s) => [s, SLOT_LABELS[s]]);

/** kcal / protein / carbs / fat inputs (per serving). */
function macroInputs(vals = {}) {
  const ins = {
    kcal: unitInput('kcal', { min: 0, placeholder: '0', value: vals.kcal ?? '' }),
    proteinG: unitInput('g', { min: 0, placeholder: '0', value: vals.proteinG ?? '' }),
    carbsG: unitInput('g', { min: 0, placeholder: '0', value: vals.carbsG ?? '' }),
    fatG: unitInput('g', { min: 0, placeholder: '0', value: vals.fatG ?? '' }),
  };
  const initial = { ...vals };
  const el = h('div', { class: 'form-grid g4' }, field('Kcal', ins.kcal), field('Protein', ins.proteinG), field('Carbs', ins.carbsG), field('Fat', ins.fatG));
  return {
    el,
    inputs: Object.values(ins).map((w) => w.input),
    read: () => Object.fromEntries(MACROS.map((k) => [k, numVal(ins[k].input) ?? 0])),
    set(v) {
      for (const k of MACROS) ins[k].input.value = v[k] ?? '';
    },
    dirty: () => MACROS.some((k) => (numVal(ins[k].input) ?? 0) !== (initial[k] ?? 0)),
  };
}

/** Servings chips 0.5 / 1 / 1.5 / 2 plus a custom number. */
function servingsPicker(initial = 1, onChange) {
  let value = initial;
  const custom = h('input', {
    type: 'number',
    inputmode: 'decimal',
    step: 'any',
    min: '0.05',
    class: 'input-sm fd-serv-custom',
    placeholder: 'Other',
    'aria-label': 'Custom servings',
    value: SERVING_PRESETS.includes(initial) ? '' : String(initial),
  });
  const chips = SERVING_PRESETS.map((v) =>
    h(
      'button',
      {
        type: 'button',
        class: 'chip',
        onclick: () => {
          value = v;
          custom.value = '';
          sync();
          onChange?.(value);
        },
      },
      servText(v),
    ),
  );
  custom.addEventListener('input', () => {
    const n = numVal(custom);
    if (n != null && n > 0) {
      value = n;
      sync();
      onChange?.(value);
    }
  });
  function sync() {
    chips.forEach((c, i) => c.classList.toggle('on', SERVING_PRESETS[i] === value && custom.value === ''));
  }
  sync();
  return {
    el: h('div', { class: 'chips fd-servings' }, chips, custom),
    get: () => value,
    set(v) {
      value = v;
      custom.value = SERVING_PRESETS.includes(v) ? '' : String(v);
      sync();
    },
  };
}

const GRAM_PRESETS = [50, 100, 150, 200, 250];
/** Grams → servings of a food with a serving weight: 2 decimals, within what the API accepts (0.05–50). */
export const gramsToServings = (grams, servingGrams) => Math.min(50, Math.max(0.05, Math.round((grams / servingGrams) * 100) / 100));
const AMOUNT_MODE_KEY = 'recomp.amountMode';

/**
 * Servings picker plus, for a food with a serving weight, a Servings / Grams toggle. In Grams mode you type the
 * weight (or tap a chip) and get() returns the equivalent servings, so the API stays per-serving.
 */
function amountPicker(initial = 1, onChange) {
  let per = null;
  let mode = 'servings';
  const serv = servingsPicker(initial, () => onChange?.());
  const gramsIn = unitInput('g', { min: 1, placeholder: '0', 'aria-label': 'Grams', enterkeyhint: 'done' });
  gramsIn.classList.add('fd-grams-input');
  const eqEl = h('span', { class: 'fd-grams-eq' });
  const chipsEl = h('div', { class: 'chips fd-gram-chips' });
  const gramsEl = h('div', { class: 'fd-grams', hidden: true }, h('div', { class: 'row' }, gramsIn, eqEl), chipsEl);
  const toggleHost = h('div', { class: 'fd-amount-mode', hidden: true });
  const grams = () => {
    const g = numVal(gramsIn.input);
    return g != null && g > 0 ? g : null;
  };

  function drawEq() {
    const g = grams();
    eqEl.replaceChildren(...(g && per ? [h('b', {}, `${fmt(gramsToServings(g, per), 2)}`), ` serving${gramsToServings(g, per) === 1 ? '' : 's'} of ${fmt(per)} g`] : [h('span', { class: 'muted' }, `1 serving = ${fmt(per ?? 0)} g`)]));
    for (const c of chipsEl.children) c.classList.toggle('on', Number(c.dataset.g) === g);
  }
  function drawChips() {
    const presets = [...new Set([Math.round(per), ...GRAM_PRESETS])].filter((g) => g > 0).sort((a, b) => a - b);
    chipsEl.replaceChildren(
      ...presets.map((g) =>
        h(
          'button',
          {
            type: 'button',
            class: 'chip',
            dataset: { g },
            onclick: () => {
              gramsIn.input.value = String(g);
              drawEq();
              onChange?.();
            },
          },
          `${fmt(g)} g`,
        ),
      ),
    );
  }
  function setMode(m, { remember = true } = {}) {
    const next = m === 'grams' && per ? 'grams' : 'servings';
    if (next === 'grams' && mode !== 'grams') gramsIn.input.value = String(Math.round(serv.get() * per));
    if (next === 'servings' && mode === 'grams' && grams()) serv.set(gramsToServings(grams(), per));
    mode = next;
    if (remember && per) localStorage.setItem(AMOUNT_MODE_KEY, mode);
    serv.el.hidden = mode === 'grams';
    gramsEl.hidden = mode !== 'grams';
    toggleHost.replaceChildren(
      segmented(
        [
          { value: 'servings', label: 'Servings' },
          { value: 'grams', label: 'Grams' },
        ],
        mode,
        (v) => {
          setMode(v);
          onChange?.();
        },
        { class: 'fd-amount-seg', label: 'Amount in' },
      ),
    );
    drawEq();
  }
  gramsIn.input.addEventListener('input', () => {
    drawEq();
    onChange?.();
  });
  setMode('servings', { remember: false });
  return {
    el: h('div', { class: 'stack tight fd-amount' }, serv.el, gramsEl),
    /** The Servings / Grams toggle, shown only for foods with a serving weight (place it next to the label). */
    toggle: toggleHost,
    get: () => (mode === 'grams' && per && grams() ? gramsToServings(grams(), per) : serv.get()),
    isGrams: () => mode === 'grams',
    set(v) {
      serv.set(v);
      if (mode === 'grams' && per) gramsIn.input.value = String(Math.round(v * per));
      drawEq();
    },
    /** The food's serving weight (g), or null: shows or hides the toggle; Grams is used if you used it last. */
    setServingGrams(g) {
      per = g > 0 ? g : null;
      mode = 'servings'; // a new food: grams are recomputed from the servings
      toggleHost.hidden = !per;
      if (per) drawChips();
      setMode(per && localStorage.getItem(AMOUNT_MODE_KEY) === 'grams' ? 'grams' : 'servings', { remember: false });
    },
  };
}

/** Field label + Servings/Grams toggle on one line. */
const amountLabel = (amount) => h('div', { class: 'fd-amount-head' }, h('span', { class: 'label' }, 'Amount'), amount.toggle);

/** A label photo as a JPEG with a long edge of at most 2000 px (also drops EXIF/GPS); Open Food Facts wants ≥ 640 px. */
async function shrinkPhoto(file) {
  if (typeof createImageBitmap !== 'function') return file;
  try {
    const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 2000 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close?.();
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
    return blob ?? file;
  } catch {
    return file;
  }
}

const LABEL_EXTRAS = [
  ['sugarsG', 'of which sugars'],
  ['satFatG', 'of which saturated'],
  ['fiberG', 'Fibre'],
  ['saltG', 'Salt'],
];

/**
 * The label of a product a scan didn't find (info.missing 'product') or found without nutrition facts ('nutrition'),
 * per 100 g, with optional front and nutrition-table photos. POSTs /api/foods/barcode/:code: added to Open Food Facts
 * when the server has an account (info.canShare). onAdded(product) gets per-serving macros, like a scan result.
 */
function addProductForm(code, info, setStatus, onAdded) {
  const existing = info.missing === 'nutrition';
  const canShare = !!info.canShare;
  const name = h('input', { type: 'text', maxlength: 120, value: info.name ?? '', placeholder: 'e.g. Skyr naturel', autocomplete: 'off', enterkeyhint: 'next', required: true });
  const brand = h('input', { type: 'text', maxlength: 60, value: info.brand ?? '', placeholder: 'Optional', autocomplete: 'off', enterkeyhint: 'next' });
  const quantity = h('input', { type: 'text', maxlength: 40, placeholder: 'e.g. 450 g', autocomplete: 'off', enterkeyhint: 'next' });
  const macro = {
    kcal: unitInput('kcal', { min: 0, max: 900, placeholder: '0', enterkeyhint: 'next' }),
    proteinG: unitInput('g', { min: 0, max: 100, placeholder: '0', enterkeyhint: 'next' }),
    carbsG: unitInput('g', { min: 0, max: 100, placeholder: '0', enterkeyhint: 'next' }),
    fatG: unitInput('g', { min: 0, max: 100, placeholder: '0', enterkeyhint: 'next' }),
  };
  const extra = Object.fromEntries(LABEL_EXTRAS.map(([k]) => [k, unitInput('g', { min: 0, max: 100, placeholder: '–' })]));
  const serving = unitInput('g', { min: 0, placeholder: '100', enterkeyhint: 'done' });
  const share = h('input', { type: 'checkbox', checked: canShare });
  const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' });
  const urls = [];

  /** Front or nutrition-table photo: the phone's camera (or gallery), shown as a thumbnail. */
  function photoSlot(field, label) {
    let file = null;
    const input = h('input', { type: 'file', accept: 'image/*', capture: 'environment', class: 'sr-only', tabindex: '-1', 'aria-hidden': 'true' });
    const thumb = h('img', { class: 'fd-photo-thumb', alt: '', hidden: true });
    const text = h('span', {}, label);
    const btn = h('button', { type: 'button', class: 'fd-photo', onclick: () => input.click() }, thumb, h('span', { class: 'fd-photo-label' }, icon('camera'), text));
    input.addEventListener('change', () => {
      const f = input.files?.[0];
      if (!f) return;
      file = f;
      const url = URL.createObjectURL(f);
      urls.push(url);
      thumb.src = url;
      thumb.hidden = false;
      btn.classList.add('has');
      text.textContent = `${label} ✓`;
    });
    return { field, label, el: h('div', {}, btn, input), get file() { return file; } };
  }
  const photos = canShare ? [photoSlot('front', 'Front'), photoSlot('nutrition', 'Nutrition table')] : [];
  const photoBox = canShare
    ? h(
        'div',
        { class: 'stack tight' },
        h('div', { class: 'label' }, 'Photos for Open Food Facts (optional)'),
        h('div', { class: 'fd-photos' }, photos.map((p) => p.el)),
      )
    : null;
  const drawSubmit = () => {
    submit.replaceChildren(icon(share.checked ? 'upload' : 'check'), share.checked ? 'Add to Open Food Facts' : 'Use these numbers');
    if (photoBox) photoBox.hidden = !share.checked;
  };
  share.addEventListener('change', drawSubmit);
  drawSubmit();

  async function send() {
    const n = name.value.trim();
    if (!n) {
      setStatus('Give it a name.', 'error');
      return name.focus();
    }
    const body = { name: n, brand: brand.value.trim(), quantity: quantity.value.trim(), existing, share: share.checked, servingGrams: numVal(serving.input) };
    for (const [k, w] of Object.entries(macro)) {
      body[k] = numVal(w.input);
      if (body[k] == null) {
        setStatus('Fill in energy, protein, carbs and fat per 100 g from the label (0 when it says 0).', 'error');
        return w.input.focus();
      }
    }
    for (const [k] of LABEL_EXTRAS) body[k] = numVal(extra[k].input);
    await busy(submit, async () => {
      setStatus(share.checked ? 'Adding to Open Food Facts…' : '');
      const product = await post(`/api/foods/barcode/${code}`, body);
      let photoErrors = 0;
      const toSend = product.shared ? photos.filter((p) => p.file) : [];
      for (const [i, p] of toSend.entries()) {
        setStatus(`Sending photo ${i + 1} of ${toSend.length}…`);
        try {
          const fd = new FormData();
          fd.set('field', p.field);
          fd.set('file', await shrinkPhoto(p.file), `${p.field}.jpg`);
          await post(`/api/foods/barcode/${code}/photo`, fd);
        } catch {
          photoErrors++;
        }
      }
      onAdded(product, photoErrors);
    }).catch(() => {});
    if (!submit.isConnected) return;
    setStatus('');
  }

  const el = h(
    'form',
    {
      class: 'stack',
      novalidate: true,
      onsubmit: (e) => {
        e.preventDefault();
        send();
      },
    },
    h(
      'div',
      { class: 'small muted' },
      existing
        ? 'Open Food Facts knows this product but not its nutrition facts. Copy them from the label (per 100 g).'
        : 'Not on Open Food Facts yet. Copy the label once (per 100 g) and the next scan finds it, for you and everyone else.',
    ),
    h('div', { class: 'tiny faint fd-scan-code' }, icon('barcode'), `Barcode ${code}`),
    field(existing ? 'Name (for your log)' : 'Product name', name),
    h('div', { class: 'form-grid' }, field('Brand', brand), existing ? null : field('Package size', quantity)),
    h('div', { class: 'label' }, 'Per 100 g, as on the label'),
    h('div', { class: 'form-grid g4' }, field('Energy', macro.kcal), field('Protein', macro.proteinG), field('Carbs', macro.carbsG), field('Fat', macro.fatG)),
    h(
      'details',
      { class: 'fd-custom' },
      h('summary', {}, 'More from the label (optional)'),
      h('div', { class: 'form-grid g4' }, LABEL_EXTRAS.map(([k, label]) => field(label, extra[k]))),
    ),
    field('One serving', serving, 'What you’d log at once, e.g. 30 g of oats. Empty = 100 g.'),
    photoBox,
    canShare
      ? h('label', { class: 'check' }, share, 'Share with Open Food Facts (public, free licence)')
      : h('div', { class: 'tiny faint' }, 'Only for your own log and library: the server has no Open Food Facts account set up (RECOMP_OFF_USER).'),
    submit,
  );
  return {
    el,
    focus: () => (existing ? macro.kcal.input : name).focus(),
    dirty: () =>
      name.value.trim() !== (info.name ?? '') ||
      brand.value.trim() !== (info.brand ?? '') ||
      !!quantity.value.trim() ||
      [...Object.values(macro), ...Object.values(extra), serving].some((w) => w.input.value.trim()) ||
      photos.some((p) => p.file),
    cleanup: () => urls.forEach((u) => URL.revokeObjectURL(u)),
  };
}

/**
 * Scan a product barcode: the camera with the browser's BarcodeDetector where there is one, and always a field
 * to type the number. Resolves with the product from /api/foods/barcode/:code, or null when closed.
 */
function scanBarcode() {
  return new Promise((resolve) => {
    let stream = null;
    let timer = 0;
    let done = false;
    let result = null;
    const video = h('video', { class: 'fd-scan-video', muted: true, autoplay: true, playsinline: true, 'aria-label': 'Camera preview' });
    video.muted = true;
    const statusEl = h('div', { class: 'small muted fd-scan-status', role: 'status' });
    const camEl = h('div', { class: 'fd-scan-cam', hidden: true }, video, h('div', { class: 'fd-scan-frame' }));
    const code = h('input', { type: 'text', inputmode: 'numeric', autocomplete: 'off', pattern: '[0-9 ]*', maxlength: 20, placeholder: 'e.g. 8712345678906', enterkeyhint: 'search', 'aria-label': 'Barcode number' });
    const findBtn = h('button', { type: 'submit', class: 'btn btn-primary' }, icon('search'), 'Look up');
    /** Under the status after a miss: add the product from its label. */
    const offerEl = h('div', { class: 'fd-scan-offer', hidden: true });
    /** The label form, once "Add it" is tapped (the scanner stops for good). */
    let adding = null;
    let discardArmed = -Infinity;

    function stop() {
      clearTimeout(timer);
      timer = 0;
      for (const t of stream?.getTracks() ?? []) t.stop();
      stream = null;
      video.srcObject = null;
    }
    const status = (text, type) => {
      statusEl.className = ['small fd-scan-status', type === 'error' ? 'c-danger' : 'muted'].join(' ');
      statusEl.textContent = text;
    };

    let sheet;
    /** A code the camera keeps seeing that wasn't found: don't look it up again and again. */
    let failed = '';
    let cameraOk = false;
    async function lookup(raw) {
      const digits = String(raw).replace(/[\s-]/g, '');
      if (!/^\d{8,14}$/.test(digits)) {
        status('A barcode is 8–14 digits.', 'error');
        code.focus();
        return;
      }
      const wasScanning = !!stream;
      stop();
      code.value = digits;
      status(`Looking up ${digits}…`);
      offerEl.hidden = true;
      findBtn.disabled = true;
      try {
        result = await get(`/api/foods/barcode/${digits}`);
      } catch (err) {
        failed = digits;
        status(`${err.message}.`, 'error');
        if (err.status === 404 && err.data?.missing) offer(digits, err.data);
      } finally {
        findBtn.disabled = false;
      }
      if (result) {
        done = true;
        buzz();
        sheet.close();
      } else if (wasScanning && cameraOk && sheet.dialog.open) startCamera(true);
    }

    function offer(digits, info) {
      const btn = h('button', { type: 'button', class: 'btn btn-outline btn-block', onclick: () => showAdd(digits, info) }, icon('plus'), info.missing === 'nutrition' ? 'Add its nutrition facts' : 'Add this product');
      offerEl.replaceChildren(btn);
      offerEl.hidden = false;
    }

    /** Swap the scanner for the label form; the camera stays off from here on. */
    function showAdd(digits, info) {
      stop();
      done = false;
      const formStatus = h('div', { class: 'small muted fd-scan-status', role: 'status' });
      const setStatus = (text, type) => {
        formStatus.className = ['small fd-scan-status', type === 'error' ? 'c-danger' : 'muted'].join(' ');
        formStatus.textContent = text;
      };
      adding = addProductForm(digits, info, setStatus, (product, photoErrors) => {
        result = product;
        done = true;
        buzz();
        if (product.shareError) toast(`Not shared with Open Food Facts: ${product.shareError}. You can still log it.`, { type: 'warn' });
        else if (photoErrors) toast(`Added, but ${photoErrors === 1 ? 'a photo' : `${photoErrors} photos`} didn’t go through`, { type: 'warn' });
        sheet.close.force();
      });
      const title = sheet.dialog.querySelector('.sheet-head h2');
      if (title) title.textContent = info.missing === 'nutrition' ? 'Add nutrition facts' : 'Add product';
      sheet.body.replaceChildren(h('div', { class: 'stack' }, adding.el, formStatus));
      adding.focus();
    }

    async function startCamera(again = false) {
      if (adding) return;
      if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) {
        status('Live scanning isn’t supported in this browser: type the number under the barcode.');
        return;
      }
      try {
        const wanted = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
        const supported = (await window.BarcodeDetector.getSupportedFormats?.()) ?? wanted;
        const formats = wanted.filter((f) => supported.includes(f));
        if (!formats.length) {
          status('This browser can’t read product barcodes: type the number instead.');
          return;
        }
        const detector = new window.BarcodeDetector({ formats });
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' }, audio: false });
        if (done || adding || !sheet.dialog.open) return stop();
        video.srcObject = stream;
        camEl.hidden = false;
        await video.play().catch(() => {});
        cameraOk = true;
        if (!again) status('Point the camera at the barcode.');
        const tick = async () => {
          if (!stream) return;
          try {
            if (video.readyState >= 2) {
              const [hit] = await detector.detect(video);
              if (hit?.rawValue && stream && hit.rawValue !== failed) return lookup(hit.rawValue);
            }
          } catch {
            /* a frame that couldn't be read: try the next one */
          }
          if (stream) timer = setTimeout(tick, 200);
        };
        tick();
      } catch (err) {
        stop();
        camEl.hidden = true;
        status(err?.name === 'NotAllowedError' ? 'Camera access was refused: type the number instead.' : 'No camera available: type the number instead.');
      }
    }

    sheet = openSheet(
      'Scan barcode',
      h(
        'form',
        {
          class: 'stack',
          novalidate: true,
          onsubmit: (e) => {
            e.preventDefault();
            lookup(code.value);
          },
        },
        camEl,
        statusEl,
        offerEl,
        h('div', { class: 'row' }, h('div', { class: 'grow' }, field('Barcode number', code)), findBtn),
        h('div', { class: 'tiny faint' }, 'Nutrition facts from Open Food Facts. Check them against the label before saving.'),
      ),
      {
        class: 'fd-scan-sheet',
        beforeClose: () => {
          if (!adding || done || !adding.dirty() || performance.now() - discardArmed < 4000) return true;
          discardArmed = performance.now();
          toast('This product isn’t added yet. Close once more to discard it.', { type: 'warn' });
          return false;
        },
        onClose: () => {
          stop();
          adding?.cleanup();
          resolve(done ? result : null);
        },
      },
    );
    startCamera();
  });
}

/** Find a product by its name on Open Food Facts. Resolves with the product (like a scan), or null when closed. */
function findOnline(words) {
  return new Promise((resolve) => {
    let result = null;
    let asked = 0;
    const input = h('input', { type: 'search', value: words, maxlength: 80, autocomplete: 'off', enterkeyhint: 'search', placeholder: 'e.g. brand and product', 'aria-label': 'Product' });
    const statusEl = h('div', { class: 'small muted', role: 'status' });
    const listEl = h('div', { class: 'fd-found' });
    let sheet;
    const row = (p) =>
      h(
        'button',
        { type: 'button', class: 'fd-found-row', onclick: () => ((result = p), sheet.close()) },
        h('span', { class: 'fd-found-main' }, h('span', { class: 'fd-found-name' }, p.name), h('span', { class: 'small muted' }, [p.source === 'library' ? 'In your library' : p.brand, p.servingLabel].filter(Boolean).join(' · '))),
        h('span', { class: 'fd-meal-figs num' }, h('b', { class: 'c-protein' }, `${fmt(p.proteinG, 1)} g`), h('span', { class: 'tiny muted' }, `${fmt(p.kcal)} kcal`)),
      );
    async function search() {
      const q = input.value.trim();
      const mine = ++asked; // only the last question counts
      listEl.replaceChildren();
      statusEl.className = 'small muted';
      if (q.length < 2) return (statusEl.textContent = 'Type a few letters of the product.');
      statusEl.textContent = 'Searching…';
      try {
        const { products } = await get('/api/foods/online' + qs({ q }));
        if (mine !== asked) return;
        statusEl.textContent = products.length ? 'Tap yours. You can still change the numbers.' : `Nothing found for “${q}”. Try fewer words, or only the brand.`;
        listEl.replaceChildren(...products.map(row));
      } catch (err) {
        if (mine !== asked) return;
        statusEl.className = 'small c-danger';
        statusEl.textContent = `${err.message.replace(/\.$/, '')}.`;
      }
    }
    sheet = openSheet(
      'Find online',
      h(
        'form',
        {
          class: 'stack',
          novalidate: true,
          onsubmit: (e) => {
            e.preventDefault();
            input.blur(); // the keyboard would cover what is found
            search();
          },
        },
        h('div', { class: 'row' }, h('div', { class: 'grow fd-search' }, icon('search'), input), h('button', { type: 'submit', class: 'btn btn-primary' }, 'Search')),
        statusEl,
        listEl,
        h('div', { class: 'tiny faint' }, 'From Open Food Facts, filled in by volunteers. Check the numbers against the label.'),
      ),
      { onClose: () => (asked++, resolve(result)) },
    );
    if (words.trim()) search();
    else input.focus();
  });
}

/** Typeahead over the loaded library: typeahead(input, () => foods, onPick). */
function typeahead(input, getFoods, onPick, { amount, onLog, onFind } = {}) {
  const list = h('div', { class: 'fd-suggest', role: 'listbox', hidden: true });
  const wrap = h('div', { class: 'fd-ta' }, input, list);
  let active = -1;
  let matches = [];
  function close() {
    list.hidden = true;
    active = -1;
  }
  function draw() {
    const q = input.value.trim().toLowerCase();
    if (!q) return close();
    matches = getFoods()
      .filter((f) => hasAll(f.name, q))
      .sort((a, b) => (b.name.toLowerCase().startsWith(q) ? 1 : 0) - (a.name.toLowerCase().startsWith(q) ? 1 : 0))
      .slice(0, 6);
    if (!matches.length) return close();
    list.replaceChildren(
      ...matches.map((f, i) =>
        h(
          'div',
          { class: ['fd-suggest-row', { active: i === active }] },
          h(
            'button',
            {
              type: 'button',
              role: 'option',
              class: 'fd-suggest-item',
              onmousedown: (e) => e.preventDefault(),
              onclick: () => {
                onPick(f);
                close();
              },
            },
            h('span', { class: 'fd-s-name' }, f.name, f.isStaple ? h('span', { class: 'fd-s-star' }, icon('star')) : null),
            h('span', { class: 'fd-s-sub' }, foodLine(f, amount?.(f) ?? 1)),
          ),
          onLog
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'btn btn-icon fd-suggest-log',
                  title: `Log ${amountText(f, amount(f))} now`,
                  'aria-label': `Log ${f.name}, ${amountText(f, amount(f))}`,
                  onmousedown: (e) => e.preventDefault(),
                  onclick: (e) => {
                    onLog(f, e.currentTarget);
                    close();
                  },
                },
                icon('plus'),
              )
            : null,
        ),
      ),
      // It is another one than these: the list lies over the button that does the same.
      ...(onFind ? [h('button', { type: 'button', class: 'fd-suggest-item fd-suggest-find', onmousedown: (e) => e.preventDefault(), onclick: () => (close(), onFind()) }, icon('search'), 'Find another online')] : []),
    );
    list.hidden = false;
  }
  input.addEventListener('input', debounce(draw, 90));
  input.addEventListener('focus', draw);
  input.addEventListener('blur', () => setTimeout(close, 120));
  input.addEventListener('keydown', (e) => {
    if (list.hidden) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      active = (active + (e.key === 'ArrowDown' ? 1 : -1) + matches.length) % matches.length;
      [...list.children].forEach((c, i) => c.classList.toggle('active', i === active));
    } else if (e.key === 'Enter') {
      const f = matches[active] ?? (matches[0].name.toLowerCase().startsWith(input.value.trim().toLowerCase()) ? matches[0] : null);
      if (!f) return;
      e.preventDefault();
      onPick(f);
      close();
    }
  });
  return wrap;
}

/* ================================================================================================ view */

export default async function render(ctx) {
  const qDate = ctx.query.get('date');
  const qTab = ctx.query.get('tab');
  const state = {
    date: isDay(qDate) ? qDate : ctx.today,
    tab: TABS.some((t) => t.id === qTab) ? qTab : 'log',
    slot: slotForHour(hour()),
    libQuery: '',
    /** Log tab: add a 'food' (library-learning form) or just 'macros' (one-off, e.g. a restaurant meal). */
    addMode: localStorage.getItem(ADD_MODE_KEY) === 'macros' ? 'macros' : 'food',
  };
  let data = await get('/api/food' + qs({ date: state.date }));

  const headEl = h('div', { class: 'page-head' });
  const weekEl = h('section', { class: 'card fd-week', 'aria-label': 'Protein per day this week' });
  const totalsEl = h('div');
  const tabsEl = h('nav', { class: 'subtabs', 'aria-label': 'Food sections' });
  const contentEl = h('div', { class: 'stack fd-content' });
  ctx.root.replaceChildren(headEl, weekEl, totalsEl, tabsEl, contentEl);

  /** Parts of the Log tab that survive refreshes (so the quick-add form keeps what you typed). */
  let logParts = null;

  async function refresh() {
    data = await get('/api/food' + qs({ date: state.date }));
    drawHead();
    drawWeek();
    drawTotals();
    updateTab();
  }
  /** Run a mutation, then refresh; errors become toasts. */
  const act = (btn, fn) => busy(btn, async () => {
    await fn();
    await refresh();
  });

  /* ---------------------------------------------------------------- header + date bar */

  function setDate(d) {
    if (!isDay(d)) return;
    state.date = d;
    ctx.setQuery({ date: d === today() ? null : d });
    logParts = null;
    refresh().catch((err) => toast(err.message, { type: 'error' }));
  }

  function drawHead() {
    const isToday = state.date === today();
    const prevEmpty = !data.yesterday?.totals?.entries;
    const copyBtn = h(
      'button',
      {
        type: 'button',
        class: 'btn btn-sm btn-outline',
        disabled: prevEmpty,
        title: prevEmpty ? `Nothing logged on ${relDay(data.yesterday.date, today())}` : `Copy everything from ${relDay(data.yesterday.date, today())}`,
        onclick: (e) =>
          act(e.currentTarget, async () => {
            const r = await post('/api/food/copy-day', { toDate: state.date });
            buzz();
            toast(r.copied ? `Copied ${r.copied} ${r.copied === 1 ? 'entry' : 'entries'} from ${isToday ? 'yesterday' : 'the day before'}` : 'Nothing to copy', {
              type: r.copied ? 'success' : 'info',
              action: r.copied
                ? {
                    label: 'Undo',
                    fn: () =>
                      busy(null, async () => {
                        await Promise.all(r.logs.map((l) => del(`/api/food/log/${l.id}`)));
                        toast('Copy undone', { type: 'info' });
                        await refresh();
                      }),
                  }
                : undefined,
            });
          }),
      },
      icon('copy'),
      isToday ? 'Copy yesterday' : 'Copy day before',
    );
    headEl.replaceChildren(
      h('h1', {}, 'Food'),
      h('span', { class: 'spacer' }),
      copyBtn,
    );
  }

  /** One line: a day back, the day (tap for the calendar), a day on. */
  function dateRow() {
    const input = h('input', { type: 'date', class: 'fd-date-input', value: state.date, tabindex: '-1', 'aria-hidden': 'true', onchange: (e) => setDate(e.target.value) });
    const open = () => {
      try {
        input.showPicker();
      } catch {
        input.focus(); // a browser without showPicker()
        input.click();
      }
    };
    const rel = relDay(state.date, today());
    const named = /^(Today|Yesterday|Tomorrow)$/.test(rel);
    return h(
      'div',
      { class: 'fd-date' },
      h('button', { type: 'button', class: 'btn btn-icon btn-ghost', 'aria-label': 'Previous day', onclick: () => setDate(addDays(state.date, -1)) }, icon('chevronLeft')),
      h(
        'button',
        { type: 'button', class: 'fd-date-label', title: 'Pick another day', onclick: open },
        named && h('b', { class: 'c-protein' }, rel),
        h('span', {}, dateDay(state.date)),
        icon('calendar'),
        input,
      ),
      state.date !== today() && h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: () => setDate(today()) }, 'Today'),
      h('button', { type: 'button', class: 'btn btn-icon btn-ghost', 'aria-label': 'Next day', onclick: () => setDate(addDays(state.date, 1)) }, icon('chevronRight')),
    );
  }

  /** The week around this day: a bar of protein per day (tap to go there) and what an average day looked like. */
  function drawWeek() {
    const w = data.week;
    const t = data.targets;
    const top = Math.max(t.proteinTarget, ...w.days.map((d) => d.proteinG));
    const text = w.daysLogged
      ? ['Average ', h('b', { class: 'c-protein' }, `${fmt(w.avgProteinG)} g`), ' · ', h('b', { class: 'c-kcal' }, `${fmt(w.avgKcal)} kcal`), ` · ${w.proteinDays} of ${w.daysLogged} ${w.daysLogged === 1 ? 'day' : 'days'} at ${t.proteinMin}+ g`]
      : ['Your average day shows here once you have logged one.'];
    weekEl.replaceChildren(
      dateRow(),
      h(
        'div',
        { class: 'fd-week-days', vars: { '--min': Math.min(1, t.proteinMin / top) } },
        w.days.map((d) => {
          const on = d.date === state.date;
          const [dow, num] = dateDay(d.date).split(' ');
          return h(
            'button',
            {
              type: 'button',
              class: ['fd-day', { on, hit: d.proteinG >= t.proteinMin }],
              'aria-current': on ? 'date' : null,
              'aria-label': `${relDay(d.date, today())}: ${d.entries ? `${fmt(d.proteinG)} g protein, ${fmt(d.kcal)} kcal` : 'nothing logged'}`,
              title: d.entries ? `${fmt(d.proteinG)} g protein · ${fmt(d.kcal)} kcal` : 'Nothing logged',
              onclick: () => !on && setDate(d.date),
            },
            h('i', { vars: { '--p': d.proteinG / top } }),
            h('b', {}, d.entries ? fmt(d.proteinG) : '–'),
            h('span', {}, `${dow.slice(0, 2)} ${num}`),
          );
        }),
      ),
      h('p', { class: 'small muted num' }, text),
    );
  }

  /* ---------------------------------------------------------------- daily macro bar */

  function drawTotals() {
    const t = data.totals;
    const tg = data.targets;
    const left = r1(tg.proteinTarget - t.proteinG);
    const kcalVariant = t.kcal > tg.kcalMax ? 'danger' : undefined;
    totalsEl.replaceChildren(
      card(
        { class: 'accent-protein fd-totals' },
        h(
          'div',
          { class: 'stack' },
          h(
            'div',
            { class: 'macro-line' },
            h(
              'div',
              { class: 'ml-top' },
              h('span', {}, h('b', { class: 'c-protein' }, `${fmt(t.proteinG, 1)}`), h('span', { class: 'muted' }, ` / ${tg.proteinTarget} g protein`)),
              h('span', { class: left > 0 ? 'muted' : 'c-protein strong' }, left > 0 ? `${fmt(left, 0)} g left` : 'Target hit'),
            ),
            bar(t.proteinG / tg.proteinTarget, 'protein'),
            h('div', { class: 'tiny faint' }, `Target zone ${tg.proteinMin}–${tg.proteinMax} g`),
          ),
          h(
            'div',
            { class: 'macro-line' },
            h(
              'div',
              { class: 'ml-top' },
              h('span', {}, h('b', { class: 'c-kcal' }, fmt(t.kcal)), h('span', { class: 'muted' }, ` / ${fmt(tg.kcalTarget)} kcal`)),
              h('span', { class: t.kcal > tg.kcalMax ? 'c-danger' : 'muted' }, data.remaining.kcal >= 0 ? `${fmt(data.remaining.kcal)} left` : `${fmt(-data.remaining.kcal)} over`),
            ),
            bar(t.kcal / tg.kcalTarget, kcalVariant),
          ),
          h(
            'div',
            { class: 'fd-cf' },
            h('span', {}, h('i', { class: 'fd-dot carbs' }), 'Carbs ', h('b', {}, `${fmt(t.carbsG, 0)} g`)),
            h('span', {}, h('i', { class: 'fd-dot fat' }), 'Fat ', h('b', {}, `${fmt(t.fatG, 0)} g`)),
            h('span', { class: 'faint' }, `${t.entries} ${t.entries === 1 ? 'entry' : 'entries'}`),
          ),
        ),
      ),
    );
  }

  /* ---------------------------------------------------------------- tabs */

  function drawTabs() {
    tabsEl.replaceChildren(
      ...TABS.map((t) =>
        h(
          'button',
          {
            type: 'button',
            class: { on: t.id === state.tab },
            'aria-current': t.id === state.tab ? 'page' : null,
            onclick: () => {
              if (state.tab === t.id) return;
              state.tab = t.id;
              ctx.setQuery({ tab: t.id === 'log' ? null : t.id });
              drawTabs();
              drawTab();
            },
          },
          icon(t.icon),
          t.label,
        ),
      ),
    );
  }

  function drawTab() {
    logParts = null;
    if (state.tab === 'log') drawLog();
    else if (state.tab === 'gap') drawGap();
    else if (state.tab === 'meals') drawMeals();
    else drawLibrary();
  }
  /** After a refresh: keep the quick-add form, redraw the rest. */
  function updateTab() {
    if (state.tab === 'log' && logParts) {
      logParts.drawUsual();
      logParts.drawSlots();
      logParts.readMeal();
    } else drawTab();
  }

  /* ================================================================ Log */

  function drawLog() {
    const slotHost = h('div', { class: 'fd-slot-pick' });
    const usualEl = h('div', { class: 'stack tight' });
    const slotsEl = h('div', { class: 'stack' });
    /** Per slot: the foods and meals offered since this tab was opened. */
    const usual = new Map();
    let formApi;

    function setSlot(slot) {
      state.slot = slot;
      slotHost.replaceChildren(
        h('span', { class: 'label' }, 'Logging to'),
        segmented(
          slotOptions.map(([value, label]) => ({ value, label })),
          state.slot,
          (v) => {
            state.slot = v;
            formApi?.onSlot();
            drawUsual();
          },
          { class: 'block', label: 'Meal slot' },
        ),
      );
      formApi?.onSlot();
      drawUsual();
    }

    /**
     * What you usually eat in this slot, at the amount you usually take: one tap logs it. The list keeps its order
     * while you log (only the ticks change), so a second tap never hits another food.
     */
    function drawUsual() {
      const slot = state.slot;
      const logged = new Set((data.slots.find((g) => g.slot === slot)?.entries ?? []).map((e) => e.foodId));
      if (!usual.has(slot)) {
        const u = data.usual.find((x) => x.slot === slot);
        usual.set(slot, { foods: u.foods, meals: u.meals.filter((m) => !m.foodIds.some((id) => logged.has(id))) });
      }
      const { foods, meals } = usual.get(slot);
      // A new food joins at the end while there is room (the first days of a new account).
      for (const f of data.usual.find((x) => x.slot === slot).foods) if (foods.length < 6 && !foods.some((x) => x.foodId === f.foodId)) foods.push(f);
      if (!foods.length) {
        usualEl.replaceChildren(
          h('span', { class: 'muted small mt-2' }, 'Foods you log show up here, so next time one tap is enough.'),
          ...(data.library.length ? [] : [h('button', { type: 'button', class: 'chip', onclick: starterSheet }, icon('plus'), 'Pick foods you often eat')]),
        );
        return;
      }
      const name = SLOT_LABELS[slot];
      const tile = ({ cls, title, sub, protein, done, label, onclick }) =>
        h(
          'button',
          { type: 'button', class: ['fd-usual', cls, { done }], 'aria-label': label, onclick },
          h('span', { class: 'fd-usual-ic' }, icon(done ? 'check' : 'plus')),
          h('span', { class: 'fd-usual-main' }, h('span', { class: 'fd-usual-name' }, title), h('span', { class: 'fd-usual-sub' }, h('b', {}, `${fmt(protein)} g`), ` · ${sub}`)),
        );
      usualEl.replaceChildren(
        h('div', { class: 'section-label mt-2' }, foods.some((f) => f.times) ? `Usual ${slot === 'snack' ? 'snacks' : name.toLowerCase()} · tap to log` : 'Tap to log'),
        h(
          'div',
          { class: 'fd-usuals' },
          meals.map((m) => {
            const done = m.foodIds.every((id) => logged.has(id));
            return tile({
              cls: 'fd-usual-meal',
              title: m.name,
              sub: `${fmt(m.kcal)} kcal · ${m.items === 2 ? 'both' : `all ${m.items}`} at once`,
              protein: m.proteinG,
              done,
              label: `Log ${m.name}, ${m.items} foods`,
              onclick: (e) => {
                if (done) return toast(`${m.name} is already logged for ${name.toLowerCase()}`, { type: 'info' });
                act(e.currentTarget, async () => {
                  const r = m.savedMealId
                    ? await post(`/api/saved-meals/${m.savedMealId}/log`, { date: state.date, mealSlot: slot })
                    : await post('/api/food/copy-day', { fromDate: m.fromDate, toDate: state.date, mealSlot: slot });
                  buzz();
                  toast(`${m.name} → ${name} (+${fmt(m.proteinG)} g)`, { action: undoLogs(r.logs) });
                });
              },
            });
          }),
          foods.map((f) =>
            tile({
              title: f.name,
              sub: amountText(f, f.servings),
              protein: f.proteinG,
              done: logged.has(f.foodId),
              label: `Log ${f.name}, ${amountText(f, f.servings)}`,
              onclick: (e) => logNow(e.currentTarget, f.foodId, f.servings),
            }),
          ),
        ),
      );
    }

    function drawSlots() {
      slotsEl.replaceChildren(...data.slots.map((g) => slotCard(g, (slot) => {
        setSlot(slot);
        formApi.focus();
      })));
    }

    const foodAdd = quickAddForm();
    const macroAdd = quickMacrosForm();
    const addBody = h('div');
    const drawAdd = () => addBody.replaceChildren(state.addMode === 'macros' ? macroAdd.el : foodAdd.el);
    const addCard = card(
      {
        title: 'Quick add',
        action: segmented(
          [
            { value: 'food', label: 'Food' },
            { value: 'macros', label: 'Quick macros' },
          ],
          state.addMode,
          (v) => {
            state.addMode = v;
            localStorage.setItem(ADD_MODE_KEY, v);
            drawAdd();
          },
          { class: 'fd-add-mode', label: 'Add a food or just macros' },
        ),
      },
      addBody,
    );
    formApi = {
      onSlot() {
        foodAdd.onSlot();
        macroAdd.onSlot();
      },
      focus: () => (state.addMode === 'macros' ? macroAdd : foodAdd).focus(),
    };
    drawAdd();
    setSlot(state.slot);
    drawSlots();
    logParts = { drawUsual, drawSlots, readMeal: foodAdd.refresh };

    contentEl.replaceChildren(card({}, slotHost, usualEl), addCard, slotsEl, room);
  }

  /** Log a library food into the chosen slot, with Undo. */
  function logNow(btn, foodId, servings, then) {
    const slot = state.slot;
    return act(btn, async () => {
      const log = await post('/api/food/log', { date: state.date, mealSlot: slot, foodId, servings });
      buzz();
      toast(`${log.label} → ${SLOT_LABELS[slot]} (+${fmt(log.proteinG, 0)} g)`, { action: undoLog(log) });
      then?.();
    });
  }
  /** The amount you usually take of a library food: in the chosen slot, else anywhere. */
  const usualServings = (f) => data.usual.find((u) => u.slot === state.slot)?.foods.find((x) => x.foodId === f.id)?.servings ?? f.usualServings;

  /** Undo for several entries logged in one go (a saved meal, a combo). */
  function undoLogs(logs) {
    return {
      label: 'Undo',
      fn: () =>
        busy(null, async () => {
          await Promise.all(logs.map((l) => del(`/api/food/log/${l.id}`)));
          toast('Removed', { type: 'info' });
          await refresh();
        }),
    };
  }

  function undoLog(log) {
    return {
      label: 'Undo',
      fn: () =>
        busy(null, async () => {
          await del(`/api/food/log/${log.id}`);
          toast('Removed', { type: 'info' });
          await refresh();
        }),
    };
  }

  /* ---------------------------------------------------------------- common foods for a new library */

  async function starterSheet() {
    let foods;
    try {
      foods = (await get('/api/foods/starter')).foods.filter((f) => !f.inLibrary);
    } catch (err) {
      return toast(err.message, { type: 'error' });
    }
    if (!foods.length) return toast('All common foods are in your library already', { type: 'info' });
    const picked = new Set();
    openSheet('Foods you often eat', (close) => {
      const save = h('button', { type: 'button', class: 'btn btn-primary btn-block', disabled: true, onclick: () => busy(save, add) });
      const drawSave = () => {
        save.disabled = !picked.size;
        save.replaceChildren(icon('plus'), picked.size ? `Add ${picked.size} ${picked.size === 1 ? 'food' : 'foods'}` : 'Tap the foods you eat');
      };
      async function add() {
        const r = await post('/api/foods/starter', { names: [...picked] });
        buzz();
        close();
        toast(`${r.added.length} ${r.added.length === 1 ? 'food' : 'foods'} in your library. Tap one to log it`);
        await refresh();
      }
      const chip = (f) => {
        const el = h(
          'button',
          {
            type: 'button',
            class: 'chip',
            'aria-pressed': 'false',
            onclick: () => {
              const on = !picked.has(f.name);
              if (on) picked.add(f.name);
              else picked.delete(f.name);
              el.classList.toggle('on', on);
              el.setAttribute('aria-pressed', String(on));
              drawSave();
            },
          },
          f.name,
          h('span', { class: 'chip-sub' }, `${fmt(f.proteinG, 0)} g P`),
        );
        return el;
      };
      drawSave();
      return h(
        'div',
        { class: 'stack' },
        h('p', { class: 'small muted' }, 'Typical values for one serving. Yours differs? Change it in your library, or scan the package.'),
        STARTER_GROUPS.map(([cat, label]) => {
          const group = foods.filter((f) => f.category === cat);
          return group.length ? h('div', { class: 'stack tight' }, h('div', { class: 'label' }, label), h('div', { class: 'chips' }, group.map(chip))) : null;
        }),
        h('div', { class: 'fd-starter-save' }, save),
      );
    });
  }

  /* ---------------------------------------------------------------- quick add */

  const room = h('div', { class: 'fd-room', hidden: true, 'aria-hidden': 'true' });
  function quickAddForm() {
    let picked = null;
    /** A product from a barcode scan that isn't in the library yet: its serving weight and barcode are saved with it. */
    let scanned = null;
    // Grows with what you type; Enter adds, like in a one-line field.
    const label = h('textarea', { rows: 1, class: 'fd-say', placeholder: 'e.g. 2 eggs, 200 g skyr', autocomplete: 'off', maxlength: 400, enterkeyhint: 'next', 'aria-label': 'Food, or a whole meal' });
    const servingLabel = h('input', { type: 'text', placeholder: '1 serving', maxlength: 60 });
    const macros = macroInputs({});
    const serv = amountPicker(1, () => preview());
    const save = h('input', { type: 'checkbox', checked: true });
    const previewEl = h('div', { class: 'fd-preview' });
    const numbersEl = h(
      'div',
      { class: 'stack' },
      field('Serving size', servingLabel),
      h('div', { class: 'label' }, 'Per serving'),
      macros.el,
      h('label', { class: 'check' }, save, 'Save new foods to my library'),
    );
    const findEl = h('button', { type: 'button', class: 'btn btn-outline btn-block', hidden: true, onclick: find }, icon('search'), 'Find it online');
    const changeEl = h('button', { type: 'button', class: 'btn btn-ghost btn-sm', hidden: true, onclick: () => showNumbers(true) }, icon('edit'), 'Different calories or protein this time');
    const pickedEl = h('div', { class: 'fd-picked', hidden: true });
    const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' });

    function preview() {
      const m = macros.read();
      const n = serv.get();
      previewEl.replaceChildren(
        h('span', { class: 'muted' }, 'Total '),
        h('b', { class: 'c-protein' }, `${fmt(m.proteinG * n, 1)} g protein`),
        h('span', { class: 'muted' }, ` · ${fmt(m.kcal * n)} kcal · C ${fmt(m.carbsG * n, 1)} · F ${fmt(m.fatG * n, 1)}`),
      );
    }
    function setPicked(f) {
      picked = f;
      if (f) scanned = null;
      pickedEl.hidden = !f && !scanned;
      if (f) pickedEl.replaceChildren(icon('check'), h('span', {}, `From your library · used ${f.useCount}×`));
      else if (scanned) {
        const from = scanned.source === 'added' ? (scanned.shared ? 'added to Open Food Facts' : 'from the label') : 'Open Food Facts';
        pickedEl.replaceChildren(icon(scanned.found ? 'search' : 'barcode'), h('span', {}, `${scanned.found ? 'Found on' : `Scanned ${scanned.barcode} ·`} ${from}${scanned.brand ? ` · ${scanned.brand}` : ''}`));
      }
      serv.set(f ? usualServings(f) : 1);
      serv.setServingGrams(f ? f.servingGrams : scanned?.servingGrams);
      showNumbers(!f);
      showForm();
    }
    /** Nothing typed yet: only the search, so the day's meals are right below it. */
    function showForm() {
      submit.hidden = !label.value.trim();
      findEl.hidden = submit.hidden || !!picked || !!scanned || !!meal;
      details.hidden = submit.hidden || !!meal;
    }
    /** A food from your library needs no numbers: only its amount. They stay one tap away. */
    function showNumbers(on) {
      numbersEl.hidden = !on;
      changeEl.hidden = on;
    }
    async function scan(btn) {
      btn.disabled = true;
      const p = await scanBarcode().finally(() => (btn.disabled = false));
      if (p) useProduct(p);
    }
    async function find() {
      const p = await findOnline(label.value.trim().replace(/\s+/g, ' '));
      if (p) useProduct({ ...p, found: true });
    }
    function useProduct(p) {
      const known = p.foodId != null ? data.library.find((f) => f.id === p.foodId) : null;
      label.value = known?.name ?? p.name;
      servingLabel.value = known?.servingLabel ?? p.servingLabel;
      macros.set(known ?? p);
      scanned = known ? null : p;
      setPicked(known ?? null);
      preview();
      const msg = known
        ? `${known.name} is in your library`
        : p.source === 'added'
          ? p.shared
            ? `Added ${p.name} to Open Food Facts. Thanks! Now log it`
            : `${p.name} is filled in: add it to log and save it`
          : `Found ${p.name}: check the macros, then add`;
      toast(msg, { type: p.shared ? 'success' : 'info' });
      if (known || p.found) toSubmit();
      else macros.inputs[0].focus();
    }
    /* A whole meal in one line: "2 eggs, 200 g skyr and a banana". The rows under the field show what was understood. */
    const mealEl = h('div', { class: 'fd-meal', 'aria-live': 'polite', hidden: true });
    const chosen = new Map(); // words typed → name of the food picked instead of the first guess
    let meal = null; // the foods read from the field, or null while it is one food
    let asOne = null; // this text is the name of one new food

    function readMeal() {
      const text = label.value.trim();
      const items = !text || text === asOne || picked ? [] : parseMeal(text, { foods: data.library, meals: data.savedMeals });
      const found = items.filter((x) => x.options.length);
      // One food without an amount goes through the suggestions; a saved meal by its name does not stand in those.
      const savedMeal = items.length === 1 && items[0].options[0]?.kind === 'meal';
      meal = found.length && (items.length > 1 || items[0].amount || savedMeal) ? items.map(mealItem) : null;
      mealEl.hidden = !meal;
      showForm();
      if (meal) drawMeal();
      onSlot();
    }
    function mealItem({ text, amount, options }) {
      const it = options.find((o) => o.name === chosen.get(text)) ?? options[0];
      if (!it) return { text, amount };
      if (it.kind === 'meal') return { text, amount, options, it, sub: plural(it.meal.items.length, 'food'), ...it.meal.totals };
      const { servings, known } = servingsFor(it.food, amount);
      const m = Object.fromEntries(MACROS.map((k) => [k, it.food[k] * servings]));
      return { text, amount, options, it, servings, known, sub: amountWords(it.food, servings, known ? amount : null), ...m };
    }
    function drawMeal() {
      const found = meal.filter((x) => x.it);
      const sum = (k) => found.reduce((n, x) => n + x[k], 0);
      mealEl.replaceChildren(
        ...meal.map((x) => {
          if (!x.it) {
            return h(
              'div',
              { class: 'fd-meal-row missing' },
              h('div', { class: 'grow' }, h('div', { class: 'fd-meal-name' }, x.text), h('div', { class: 'small c-warn' }, 'Not in your library')),
              h('button', { type: 'button', class: 'btn btn-sm', onclick: () => foodForm(null, x.text) }, icon('plus'), 'Add'),
            );
          }
          const name =
            x.options.length > 1
              ? select(
                  x.options.map((o) => [o.name, o.name]),
                  x.it.name,
                  { class: 'fd-meal-pick', 'aria-label': `Food for “${x.text}”`, onchange: (e) => (chosen.set(x.text, e.currentTarget.value), readMeal()) },
                )
              : h('div', { class: 'fd-meal-name' }, x.it.name);
          return h(
            'div',
            { class: 'fd-meal-row' },
            h('div', { class: 'grow' }, name, h('div', { class: ['small num', x.known === false ? 'c-warn' : 'muted'] }, x.known === false ? 'Weight of a serving unknown: counted as one' : x.sub)),
            h('div', { class: 'fd-meal-figs num' }, h('b', { class: 'c-protein' }, `${fmt(x.proteinG, 0)} g`), h('span', { class: 'tiny muted' }, `${fmt(x.kcal)} kcal`)),
          );
        }),
        h('div', { class: 'fd-preview' }, h('span', { class: 'muted' }, 'Total '), h('b', { class: 'c-protein' }, `${fmt(sum('proteinG'), 1)} g protein`), h('span', { class: 'muted' }, ` · ${fmt(sum('kcal'))} kcal · C ${fmt(sum('carbsG'), 1)} · F ${fmt(sum('fatG'), 1)}`)),
        h('button', { type: 'button', class: 'btn btn-ghost btn-sm', onclick: () => ((asOne = label.value.trim()), readMeal(), macros.inputs[0].focus()) }, 'No, this is one new food'),
      );
    }
    /** One request per food, so it is the same entry as from any other button. What did not make it stays in the field. */
    function logMeal() {
      const slot = state.slot;
      const todo = meal.filter((x) => x.it);
      const left = new Set(meal);
      act(submit, async () => {
        const logs = [];
        try {
          for (const x of todo) {
            if (x.it.kind === 'meal') logs.push(...(await post(`/api/saved-meals/${x.it.meal.id}/log`, { date: state.date, mealSlot: slot })).logs);
            else logs.push(await post('/api/food/log', { date: state.date, mealSlot: slot, foodId: x.it.food.id, servings: x.servings }));
            left.delete(x);
          }
        } catch (err) {
          if (logs.length) await refresh().catch(() => {}); // some are in: show those
          throw err;
        } finally {
          // One food that is not in the library goes back as a name: the form below asks for its numbers.
          const rest = left.size === 1 && ![...left][0].it ? [...left][0].text : [...left].map((x) => (x.amount ? `${x.amount.n} ${x.amount.unit === 'count' ? '' : `${x.amount.unit} `}${x.text}` : x.text)).join(', ');
          reset();
          label.value = rest;
          for (const x of left) if (x.it) chosen.set(x.text, x.it.name);
          readMeal(); // what was not saved is ready to try again, as the same food
          if (logs.length) {
            buzz();
            toast(`${plural(logs.length, 'food')} → ${SLOT_LABELS[slot]} (+${fmt(logs.reduce((n, l) => n + l.proteinG, 0), 0)} g)`, { action: undoLogs(logs) });
          }
        }
      });
    }

    function onSlot() {
      const n = meal?.reduce((sum, x) => sum + (x.it?.kind === 'meal' ? x.it.meal.items.length : x.it ? 1 : 0), 0);
      submit.replaceChildren(icon('plus'), n ? `Add ${plural(n, 'food')} to ${SLOT_LABELS[state.slot]}` : `Add to ${SLOT_LABELS[state.slot]}`);
    }
    // Browsers without field-sizing: about 26 characters fit on a line on a phone.
    if (!CSS.supports('field-sizing', 'content')) label.addEventListener('input', () => (label.rows = Math.min(4, Math.ceil(label.value.length / 26) || 1)));
    /** Everything is filled in: focus the button (which also puts the phone's keyboard away). */
    function toSubmit() {
      submit.focus({ preventScroll: true });
      submit.scrollIntoView({ block: 'nearest' });
    }
    const pick = (f) => {
      label.value = f.name;
      servingLabel.value = f.servingLabel;
      macros.set({ kcal: f.kcal, proteinG: f.proteinG, carbsG: f.carbsG, fatG: f.fatG });
      setPicked(f);
      preview();
      toSubmit();
    };
    const ta = typeahead(label, () => data.library, pick, {
      amount: usualServings,
      onLog: (f, btn) => {
        label.blur();
        logNow(btn, f.id, usualServings(f), reset);
      },
      onFind: find,
    });
    // On a phone the keyboard takes half the screen: move the search up so its results fit above it.
    label.addEventListener('focus', () => {
      if (!matchMedia('(max-width: 899.98px)').matches) return;
      room.hidden = false;
      form.scrollIntoView({ block: 'start' });
    });
    // The page may be too short to move it up that far. The extra room goes away once it is out of sight, so nothing jumps.
    const tidy = () => {
      if (!room.hidden && document.activeElement !== label && room.getBoundingClientRect().top >= innerHeight) room.hidden = true;
    };
    window.addEventListener('scroll', tidy, { passive: true });
    ctx.onCleanup(() => window.removeEventListener('scroll', tidy));
    label.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' || e.shiftKey || e.isComposing || e.defaultPrevented) return;
      e.preventDefault();
      readMeal();
      // Enter on a new name goes on to its numbers instead of saving a food without any.
      if (meal || picked || !label.value.trim()) form.requestSubmit();
      else macros.inputs[0].focus();
    });
    label.addEventListener('input', () => {
      if (picked && label.value.trim().toLowerCase() !== picked.name.toLowerCase()) setPicked(null);
      readMeal();
    });
    const scanBtn = h('button', { type: 'button', class: 'btn btn-outline fd-scan-btn', title: 'Scan a product barcode', 'aria-label': 'Scan barcode', onclick: (e) => scan(e.currentTarget) }, icon('barcode'), h('span', { class: 'fd-scan-text' }, 'Scan'));
    for (const i of macros.inputs) i.addEventListener('input', preview);

    function reset() {
      label.value = '';
      servingLabel.value = '';
      macros.set({});
      scanned = null;
      asOne = null;
      chosen.clear();
      setPicked(null);
      preview();
      readMeal();
    }

    const details = h('div', { class: 'stack' }, pickedEl, h('div', { class: 'field' }, amountLabel(serv), serv.el), numbersEl, previewEl);
    const form = h(
      'form',
      {
        class: 'stack',
        novalidate: true,
        onsubmit: (e) => {
          e.preventDefault();
          readMeal();
          if (meal) return logMeal();
          const name = label.value.trim().replace(/\s+/g, ' ');
          if (!name) {
            toast('Type a food name (or pick one)', { type: 'warn' });
            label.focus();
            return;
          }
          const m = macros.read();
          const servings = serv.get();
          const sameAsPicked = picked && MACROS.every((k) => Math.abs((picked[k] ?? 0) - m[k]) < 0.001);
          let body;
          if (picked && sameAsPicked) body = { date: state.date, mealSlot: state.slot, foodId: picked.id, servings };
          else if (picked) body = { date: state.date, mealSlot: state.slot, foodId: picked.id, servings, ...m };
          else {
            body = { date: state.date, mealSlot: state.slot, label: name, servings, ...m, saveToLibrary: save.checked, servingLabel: servingLabel.value.trim() || '1 serving' };
            if (scanned) Object.assign(body, { servingGrams: scanned.servingGrams, barcode: scanned.barcode });
          }
          act(submit, async () => {
            const log = await post('/api/food/log', body);
            buzz();
            toast(`Logged ${log.label} (+${fmt(log.proteinG, 0)} g protein)`, { action: undoLog(log) });
            reset();
          });
        },
      },
      h('div', { class: 'fd-food-row' }, h('div', { class: 'grow' }, field('Food, or a whole meal', ta)), scanBtn),
      mealEl,
      findEl,
      details,
      submit,
      changeEl,
    );
    onSlot();
    preview();
    showForm();
    return {
      el: form,
      onSlot,
      /** The library changed: a food that was missing may be there now. */
      refresh: readMeal,
      focus() {
        form.scrollIntoView({ behavior: 'smooth', block: 'start' });
        label.focus({ preventScroll: true });
      },
    };
  }

  /** One-off macros (a restaurant meal, a guess): logged without adding anything to the library. */
  function quickMacrosForm() {
    const label = h('input', { type: 'text', placeholder: 'Quick entry', maxlength: 120, autocomplete: 'off', enterkeyhint: 'next', 'aria-label': 'Label (optional)' });
    const kcal = unitInput('kcal', { min: 0, placeholder: '0', enterkeyhint: 'next' });
    const protein = unitInput('g', { min: 0, placeholder: '0', enterkeyhint: 'next' });
    const carbs = unitInput('g', { min: 0, placeholder: 'optional' });
    const fat = unitInput('g', { min: 0, placeholder: 'optional' });
    const save = h('input', { type: 'checkbox' });
    const submit = h('button', { type: 'submit', class: 'btn btn-primary btn-block' });
    const onSlot = () => submit.replaceChildren(icon('bolt'), `Log to ${SLOT_LABELS[state.slot]}`);
    const form = h(
      'form',
      {
        class: 'stack',
        novalidate: true,
        onsubmit: (e) => {
          e.preventDefault();
          const k = numVal(kcal.input);
          const p = numVal(protein.input);
          if (k == null && p == null) {
            toast('Enter at least calories or protein', { type: 'warn' });
            kcal.input.focus();
            return;
          }
          const body = {
            date: state.date,
            mealSlot: state.slot,
            label: label.value.trim() || 'Quick entry',
            servings: 1,
            kcal: Math.max(0, k ?? 0),
            proteinG: Math.max(0, p ?? 0),
            carbsG: Math.max(0, numVal(carbs.input) ?? 0),
            fatG: Math.max(0, numVal(fat.input) ?? 0),
            saveToLibrary: save.checked,
          };
          act(submit, async () => {
            const log = await post('/api/food/log', body);
            buzz();
            toast(`Logged ${log.label} (+${fmt(log.proteinG, 0)} g protein)`, { action: undoLog(log) });
            for (const i of [label, kcal.input, protein.input, carbs.input, fat.input]) i.value = '';
            save.checked = false;
          });
        },
      },
      field('Label', label, 'Optional, e.g. “Burrito at work”'),
      h('div', { class: 'form-grid g4' }, field('Kcal', kcal), field('Protein', protein), field('Carbs', carbs), field('Fat', fat)),
      h('label', { class: 'check' }, save, 'Also save to my library'),
      submit,
    );
    onSlot();
    return {
      el: form,
      onSlot,
      focus() {
        form.scrollIntoView({ behavior: 'smooth', block: 'center' });
        kcal.input.focus({ preventScroll: true });
      },
    };
  }

  /* ---------------------------------------------------------------- meal slots */

  function slotCard(g, onAdd) {
    const t = g.totals;
    const head = h(
      'div',
      { class: 'card-head' },
      h('h2', {}, SLOT_LABELS[g.slot]),
      h('span', { class: 'fd-slot-sum' }, g.entries.length ? [h('b', { class: 'c-protein' }, `${fmt(t.proteinG, 0)} g`), ` · ${fmt(t.kcal)} kcal`] : null),
      h('span', { class: 'spacer' }),
      g.entries.length
        ? h('button', { type: 'button', class: 'btn btn-sm btn-ghost', title: 'Save this meal for one-tap logging', onclick: () => saveSlotAsMeal(g.slot) }, icon('save'), 'Save as meal')
        : h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: () => onAdd(g.slot) }, icon('plus'), 'Add'),
    );
    return h(
      'section',
      { class: ['card', 'fd-slot', !g.entries.length && 'fd-slot-empty'] },
      head,
      g.entries.length ? h('div', { class: 'list' }, g.entries.map(entryRow)) : h('div', { class: 'muted small' }, 'Nothing logged yet.'),
    );
  }

  function entryRow(e) {
    const panel = h('div', { class: 'fd-entry-panel', hidden: true });
    const row = h(
      'button',
      {
        type: 'button',
        class: 'list-item fd-entry',
        'aria-expanded': 'false',
        onclick: () => {
          const open = panel.hidden;
          if (open && !panel.firstChild) panel.append(entryEditor(e, () => row.click()));
          panel.hidden = !open;
          row.setAttribute('aria-expanded', String(open));
          row.classList.toggle('open', open);
        },
      },
      h('span', { class: 'li-main' }, h('span', { class: 'li-title' }, e.label), h('span', { class: 'li-sub' }, `${servText(e.servings)} · ${macroText(e)}`)),
      h('span', { class: 'li-end' }, h('b', { class: 'c-protein' }, `${fmt(e.proteinG, 1)} g`), icon('chevronDown', 'fd-chev')),
    );
    return h('div', { class: 'fd-entry-wrap' }, row, panel);
  }

  function entryEditor(e, close) {
    const per = perServing(e);
    const serv = amountPicker(e.servings);
    serv.setServingGrams(e.foodId != null ? data.library.find((f) => f.id === e.foodId)?.servingGrams : null);
    const slotSel = select(slotOptions, e.mealSlot, { 'aria-label': 'Meal slot' });
    const label = h('input', { type: 'text', value: e.label, maxlength: 120 });
    const macros = macroInputs(per);
    const isToday = state.date === today();
    return h(
      'div',
      { class: 'stack' },
      h('div', { class: 'form-grid' }, field('Name', label), field('Meal', slotSel)),
      h('div', { class: 'field' }, amountLabel(serv), serv.el),
      h('div', { class: 'label' }, 'Per serving'),
      macros.el,
      h(
        'div',
        { class: 'form-actions fd-entry-actions' },
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-danger btn-sm',
            onclick: confirmTap(async () => {
              await del(`/api/food/log/${e.id}`);
              toast(`Deleted ${e.label}`, { type: 'info' });
              await refresh();
            }, 'Delete?'),
          },
          icon('trash'),
          'Delete',
        ),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-sm btn-outline',
            title: 'Log this again today',
            onclick: (ev) =>
              act(ev.currentTarget, async () => {
                const body = { date: today(), mealSlot: e.mealSlot, servings: e.servings, ...per };
                if (e.foodId != null) body.foodId = e.foodId;
                else Object.assign(body, { label: e.label, saveToLibrary: false });
                await post('/api/food/log', body);
                buzz();
                toast(`${e.label} logged ${isToday ? 'again' : 'today'}`);
              }),
          },
          icon('repeat'),
          isToday ? 'Repeat' : 'Log today',
        ),
        h('span', { class: 'spacer' }),
        h('button', { type: 'button', class: 'btn btn-sm btn-ghost', onclick: close }, 'Cancel'),
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-sm btn-primary',
            onclick: (ev) =>
              act(ev.currentTarget, async () => {
                const body = { servings: serv.get(), mealSlot: slotSel.value };
                const name = label.value.trim();
                if (name && name !== e.label) body.label = name;
                if (macros.dirty()) Object.assign(body, macros.read());
                await patch(`/api/food/log/${e.id}`, body);
                toast('Saved');
              }),
          },
          icon('check'),
          'Save',
        ),
      ),
    );
  }

  function saveSlotAsMeal(slot) {
    const name = h('input', { type: 'text', maxlength: 120, value: `My ${SLOT_LABELS[slot].toLowerCase()}`, enterkeyhint: 'done' });
    const items = data.slots.find((g) => g.slot === slot)?.entries ?? [];
    openSheet(`Save ${SLOT_LABELS[slot].toLowerCase()} as a meal`, (close) => {
      const btn = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, icon('save'), 'Save meal');
      const form = h(
        'form',
        {
          class: 'stack',
          onsubmit: (e) => {
            e.preventDefault();
            if (!name.value.trim()) return name.focus();
            act(btn, async () => {
              const m = await post('/api/saved-meals', { name: name.value.trim(), fromDate: state.date, mealSlot: slot });
              toast(`Saved “${m.name}” (${m.items.length} items)`);
              close();
            });
          },
        },
        field('Meal name', name),
        h('div', { class: 'small muted' }, items.map((i) => `${servText(i.servings)} ${i.label}`).join(' · ')),
        btn,
      );
      setTimeout(() => name.select(), 50);
      return form;
    });
  }

  /* ================================================================ Protein gap */

  function drawGap() {
    const host = h('div', { class: 'stack' });
    contentEl.replaceChildren(host);
    const draw = (gap) => host.replaceChildren(...gapContent(gap));
    if (data.proteinGap) draw(data.proteinGap);
    get('/api/food/protein-gap' + qs({ date: state.date }))
      .then((gap) => {
        if (state.tab === 'gap' && host.isConnected) draw(gap);
      })
      .catch((err) => toast(err.message, { type: 'error' }));
  }

  function gapContent(gap) {
    const defSlot = hour() >= 17 ? 'dinner' : 'snack';
    const summary = card(
      { class: 'accent-protein', title: 'Fill my protein gap' },
      h(
        'div',
        { class: 'cols-2' },
        h('div', { class: 'stat' }, h('span', { class: 'stat-label' }, 'Protein left'), h('span', { class: 'stat-value c-protein' }, fmt(gap.proteinRemainingG, 0), h('span', { class: 'unit' }, 'g')), h('span', { class: 'stat-sub' }, `${fmt(gap.totals.proteinG, 0)} of ${gap.proteinTargetG} g`)),
        h(
          'div',
          { class: 'stat' },
          h('span', { class: 'stat-label' }, 'Calories left'),
          h('span', { class: ['stat-value', gap.kcalRemaining < 0 ? 'c-warn' : 'c-kcal'] }, fmt(gap.kcalRemaining), h('span', { class: 'unit' }, 'kcal')),
          h('span', { class: 'stat-sub' }, `+${gap.flexKcal} kcal flex allowed`),
        ),
      ),
    );
    if (gap.proteinRemainingG <= 0) return [summary, card({}, empty('trophy', 'Protein target hit', 'Nothing left to fill today. Nice work.'))];
    if (!gap.combos.length)
      return [summary, card({}, empty('search', 'No suggestions yet', 'Log a few high-protein foods (or add them to your library) and combos that close the gap will show up here.'))];
    const fitBadge = {
      closes_gap: h('span', { class: 'badge protein' }, icon('check'), 'Closes the gap'),
      close: h('span', { class: 'badge kcal' }, 'Close'),
      partial: h('span', { class: 'badge warn' }, 'Partial'),
    };
    return [
      summary,
      h('div', { class: 'section-label' }, 'Suggested from your history'),
      ...gap.combos.map((c) => {
        const isMeal = c.kind === 'saved_meal';
        const meal = isMeal ? data.savedMeals.find((m) => m.id === c.savedMealId) : null;
        const slotSel = select(slotOptions, meal?.defaultSlot && meal.defaultSlot !== 'snack' && hour() < 17 ? meal.defaultSlot : defSlot, { class: 'input-sm fd-combo-slot', 'aria-label': 'Meal slot' });
        return h(
          'section',
          { class: ['card', 'fd-combo', { 'fd-combo-meal': isMeal }] },
          h('div', { class: 'row between' }, h('span', { class: 'fd-combo-total' }, h('b', { class: 'c-protein' }, `+${fmt(c.proteinG, 0)} g`), h('span', { class: 'muted' }, ` · ${fmt(c.kcal)} kcal`)), fitBadge[c.fit]?.cloneNode(true)),
          isMeal ? h('div', { class: 'fd-combo-meal-name' }, icon('book'), h('span', {}, `${c.scale === 1 ? '' : c.scale === 0.5 ? '½ ' : `${servText(c.scale)} `}${meal?.name ?? c.label}`), h('span', { class: 'badge kcal' }, 'Saved meal')) : null,
          h(
            'div',
            { class: 'list mt-1' },
            c.items.map((it) =>
              h(
                'div',
                { class: 'list-item fd-combo-item' },
                h('span', { class: 'li-main' }, h('span', { class: 'li-title' }, `${servText(it.servings)} ${it.name}`), h('span', { class: 'li-sub' }, [it.servingLabel, `${fmt(it.kcal)} kcal`].filter(Boolean).join(' · '))),
                h('span', { class: 'li-end c-protein strong' }, `${fmt(it.proteinG, 0)} g`),
              ),
            ),
          ),
          c.proteinShortfallG > 0 || c.kcalOverBudget > 0
            ? h(
                'div',
                { class: 'small mt-1' },
                c.proteinShortfallG > 0 ? h('span', { class: 'muted' }, `${fmt(c.proteinShortfallG, 0)} g still short. `) : null,
                c.kcalOverBudget > 0 ? h('span', { class: 'c-warn' }, `${fmt(c.kcalOverBudget)} kcal over budget.`) : null,
              )
            : null,
          h(
            'div',
            { class: 'row mt-2' },
            slotSel,
            h(
              'button',
              {
                type: 'button',
                class: 'btn btn-primary grow',
                onclick: (e) =>
                  act(e.currentTarget, async () => {
                    const logs = [];
                    if (isMeal) logs.push(...(await post(`/api/saved-meals/${c.savedMealId}/log`, { date: state.date, mealSlot: slotSel.value, scale: c.scale ?? 1 })).logs);
                    else for (const it of c.items) logs.push(await post('/api/food/log', { date: state.date, mealSlot: slotSel.value, foodId: it.foodId, servings: it.servings }));
                    buzz();
                    toast(`Logged ${isMeal ? c.label : 'combo'} to ${SLOT_LABELS[slotSel.value]} (+${fmt(c.proteinG, 0)} g protein)`, { action: undoLogs(logs) });
                  }),
              },
              icon('bolt'),
              isMeal ? 'Log meal' : 'Log combo',
            ),
          ),
        );
      }),
    ];
  }

  /* ================================================================ Saved meals */

  function drawMeals() {
    const meals = data.savedMeals;
    const top = h('div', { class: 'row' }, h('div', { class: 'grow muted small' }, meals.length ? `${meals.length} saved ${meals.length === 1 ? 'meal' : 'meals'}` : ''), h('button', { type: 'button', class: 'btn btn-primary', onclick: () => mealBuilder(null) }, icon('plus'), 'New meal'));
    if (!meals.length) {
      contentEl.replaceChildren(top, card({}, empty('book', 'No saved meals yet', 'Build one here, or tap “Save as meal” on a meal slot in the Log tab to reuse it with one tap.')));
      return;
    }
    contentEl.replaceChildren(top, ...meals.map(mealCard));
  }

  /** "2 portions", "0.62 portion". */
  const portionText = (n) => `${fmt(n, 2)} ${n > 1 ? 'portions' : 'portion'}`;

  /** Another amount than one portion: in portions, or from the weight of the whole dish and of your plate. */
  function mealAmountSheet(m, slot) {
    const previewEl = h('div', { class: 'fd-preview' });
    const amount = servingsPicker(1, () => {
      plate.input.value = '';
      preview();
    });
    const whole = unitInput('g', { min: 1, value: m.cookedG ?? '', placeholder: 'e.g. 1800', 'aria-label': 'Whole dish, in grams' });
    const plate = unitInput('g', { min: 1, placeholder: 'e.g. 450', 'aria-label': 'Your plate, in grams' });
    const weigh = () => {
      const [w, p] = [numVal(whole.input), numVal(plate.input)];
      if (!(w > 0) || !(p > 0)) return;
      amount.set(Math.max(0.02, Math.round((p / w) * (m.portions ?? 1) * 100) / 100));
      preview();
    };
    for (const u of [whole, plate]) u.input.addEventListener('input', weigh);
    function preview() {
      const n = amount.get();
      previewEl.replaceChildren(h('span', { class: 'muted' }, `${portionText(n)} · `), h('b', { class: 'c-protein' }, `${fmt(m.totals.proteinG * n, 0)} g protein`), h('span', { class: 'muted' }, ` · ${fmt(m.totals.kcal * n)} kcal`));
    }
    preview();
    openSheet(`Log ${m.name}`, (close) => {
      const btn = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, icon('plus'), 'Log');
      return h(
        'form',
        {
          class: 'stack',
          novalidate: true,
          onsubmit: (e) => {
            e.preventDefault();
            busy(btn, async () => {
              await logMeal(m, slot, amount.get());
              close();
              // For the next plate from the same pan; not worth a message when it cannot be kept.
              const w = Math.round(numVal(whole.input) ?? 0);
              if (w > 0 && w !== m.cookedG) await patch(`/api/saved-meals/${m.id}`, { cookedG: w }).then(refresh, () => {});
            });
          },
        },
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'Meal'), segmented(slotOptions.map(([value, label]) => ({ value, label })), slot, (v) => (slot = v), { class: 'block', label: 'Meal slot' })),
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'Portions'), amount.el),
        h('div', { class: 'form-grid' }, field(`Whole dish${m.portions > 1 ? ` (${m.portions} portions)` : ''}`, whole), field('Your plate', plate)),
        h('p', { class: 'small muted' }, 'Or weigh it: the food in the pan once when it is ready, then only your plate. Recomp works out your part.'),
        previewEl,
        btn,
      );
    });
  }

  async function logMeal(m, slot, scale = 1) {
    const r = await post(`/api/saved-meals/${m.id}/log`, { date: state.date, mealSlot: slot, ...(scale !== 1 && { scale }) });
    buzz();
    toast(`${scale === 1 ? '' : `${portionText(scale)} `}${m.name} → ${SLOT_LABELS[slot]} (+${fmt(r.totals.proteinG, 0)} g protein)`, { action: undoLogs(r.logs) });
    await refresh();
  }

  function mealCard(m) {
    const slotSel = select(slotOptions, m.defaultSlot, { class: 'input-sm fd-combo-slot', 'aria-label': 'Meal slot' });
    return h(
      'section',
      { class: 'card fd-meal' },
      h(
        'div',
        { class: 'row top' },
        h(
          'div',
          { class: 'grow' },
          h('div', { class: 'fd-meal-name' }, m.name),
          h('div', { class: 'small muted' }, h('b', { class: 'c-protein' }, `${fmt(m.totals.proteinG, 0)} g protein`), ` · ${macroText(m.totals)}`),
        ),
        h('button', { type: 'button', class: 'btn btn-icon btn-sm btn-ghost', 'aria-label': `Edit ${m.name}`, onclick: () => mealBuilder(m) }, icon('edit')),
      ),
      h(
        'div',
        { class: 'fd-meal-items' },
        m.items.map((it) => h('div', { class: 'fd-meal-item' }, h('span', { class: 'ellipsis grow' }, `${servText(it.servings)} ${it.label}`), h('span', { class: 'num muted' }, `${fmt(it.proteinG, 0)} g · ${fmt(it.kcal)}`))),
      ),
      h('div', { class: 'tiny faint mt-1' }, [m.portions > 1 && `Makes ${m.portions} portions, this is one`, m.useCount ? `Logged ${m.useCount}×` : 'Not logged yet', m.notes].filter(Boolean).join(' · ')),
      h(
        'div',
        { class: 'row mt-2' },
        slotSel,
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-primary grow',
            onclick: (e) => busy(e.currentTarget, () => logMeal(m, slotSel.value)),
          },
          icon('plus'),
          m.portions > 1 ? 'Log 1 portion' : 'Log meal',
        ),
        h('button', { type: 'button', class: 'btn btn-icon', 'aria-label': `Log another amount of ${m.name}`, title: 'Another amount', onclick: () => mealAmountSheet(m, slotSel.value) }, icon('scale')),
      ),
    );
  }

  /** Create or edit a saved meal in a sheet. Items keep per-serving macros while editing. */
  function mealBuilder(meal) {
    /** Here the items are what goes in the pan; the server keeps them per portion. */
    let portions = meal?.portions ?? 1;
    const items = (meal?.items ?? []).map((it) => ({ foodId: it.foodId, label: it.label, servings: Math.round(it.servings * portions * 100) / 100, per: perServing(it) }));
    const portionsIn = h('input', { type: 'number', inputmode: 'numeric', step: 1, min: 1, max: 24, value: String(portions), 'aria-label': 'Portions it makes' });
    portionsIn.addEventListener('input', () => {
      const n = numVal(portionsIn);
      if (!Number.isInteger(n) || n < 1 || n > 24) return;
      portions = n;
      drawTotal();
    });
    portionsIn.addEventListener('change', () => (portionsIn.value = String(portions)));
    const name = h('input', { type: 'text', maxlength: 120, value: meal?.name ?? '', placeholder: 'e.g. Skyr bowl' });
    let defaultSlot = meal?.defaultSlot ?? 'snack';
    const notes = h('textarea', { maxlength: 500, placeholder: 'Optional notes', rows: 2 });
    notes.value = meal?.notes ?? '';
    const itemsEl = h('div', { class: 'list fd-builder-items' });
    const totalEl = h('div', { class: 'fd-preview' });

    function drawItems() {
      if (!items.length) itemsEl.replaceChildren(h('div', { class: 'muted small fd-builder-empty' }, 'Add foods from your library or a custom ingredient below.'));
      else
        itemsEl.replaceChildren(
          ...items.map((it, idx) => {
            const sv = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: '0.05', class: 'input-sm fd-builder-serv', value: String(it.servings), 'aria-label': `Servings of ${it.label}` });
            sv.addEventListener('input', () => {
              const n = numVal(sv);
              if (n && n > 0) {
                it.servings = n;
                drawTotal();
              }
            });
            return h(
              'div',
              { class: 'list-item' },
              h('span', { class: 'li-main' }, h('span', { class: 'li-title' }, it.label), h('span', { class: 'li-sub' }, `per serving ${fmt(it.per.proteinG, 1)} g P · ${fmt(it.per.kcal)} kcal`)),
              sv,
              h(
                'button',
                {
                  type: 'button',
                  class: 'btn btn-icon btn-sm btn-ghost',
                  'aria-label': `Remove ${it.label}`,
                  onclick: () => {
                    items.splice(idx, 1);
                    drawItems();
                  },
                },
                icon('x'),
              ),
            );
          }),
        );
      drawTotal();
    }
    function drawTotal() {
      const t = { kcal: 0, proteinG: 0, carbsG: 0, fatG: 0 };
      for (const it of items) for (const k of MACROS) t[k] += it.per[k] * it.servings;
      const line = (label, by) => [h('span', { class: 'muted' }, `${label} `), h('b', { class: 'c-protein' }, `${fmt(t.proteinG / by, 1)} g protein`), h('span', { class: 'muted' }, ` · ${macroText(Object.fromEntries(MACROS.map((k) => [k, t[k] / by])))}`)];
      totalEl.replaceChildren(...(portions === 1 ? line('Total', 1) : [h('div', {}, line('Whole dish', 1)), h('div', {}, line('One portion', portions))]));
    }

    const search = h('input', { type: 'text', placeholder: 'Add from library…', autocomplete: 'off', 'aria-label': 'Add from library' });
    const ta = typeahead(search, () => data.library, (f) => {
      items.push({ foodId: f.id, label: f.name, servings: 1, per: { kcal: f.kcal, proteinG: f.proteinG, carbsG: f.carbsG, fatG: f.fatG } });
      search.value = '';
      drawItems();
    });

    const customLabel = h('input', { type: 'text', placeholder: 'Ingredient name', maxlength: 120 });
    const customServ = h('input', { type: 'number', inputmode: 'decimal', step: 'any', min: '0.05', value: '1', 'aria-label': 'Servings' });
    const customMacros = macroInputs({});
    const custom = h(
      'details',
      { class: 'fd-custom' },
      h('summary', {}, 'Custom ingredient'),
      h(
        'div',
        { class: 'stack mt-1' },
        h('div', { class: 'form-grid' }, field('Name', customLabel), field('Servings', customServ)),
        h('div', { class: 'label' }, 'Per serving'),
        customMacros.el,
        h(
          'button',
          {
            type: 'button',
            class: 'btn btn-outline btn-sm',
            onclick: () => {
              const label = customLabel.value.trim();
              if (!label) return customLabel.focus();
              items.push({ foodId: null, label, servings: numVal(customServ) || 1, per: customMacros.read() });
              customLabel.value = '';
              customServ.value = '1';
              customMacros.set({});
              drawItems();
            },
          },
          icon('plus'),
          'Add ingredient',
        ),
      ),
    );

    openSheet(meal ? 'Edit saved meal' : 'New saved meal', (close) => {
      const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary grow' }, icon('save'), meal ? 'Save changes' : 'Create meal');
      drawItems();
      return h(
        'form',
        {
          class: 'stack',
          onsubmit: (e) => {
            e.preventDefault();
            const n = name.value.trim();
            if (!n) return name.focus();
            if (!items.length) return toast('Add at least one item', { type: 'warn' });
            const body = {
              name: n,
              defaultSlot,
              notes: notes.value.trim(),
              portions,
              items: items.map((it) => ({ ...(it.foodId != null ? { foodId: it.foodId } : {}), label: it.label, servings: it.servings, ...it.per })),
            };
            act(saveBtn, async () => {
              if (meal) await patch(`/api/saved-meals/${meal.id}`, body);
              else await post('/api/saved-meals', body);
              toast(meal ? 'Meal updated' : `Saved “${n}”`);
              close();
            });
          },
        },
        field('Name', name),
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'Default meal'), segmented(slotOptions.map(([value, label]) => ({ value, label })), defaultSlot, (v) => (defaultSlot = v), { class: 'block' })),
        field('Makes how many portions?', portionsIn, 'For a dish you cook for several meals: add everything that goes in, and Recomp divides it.'),
        h('div', { class: 'row between label' }, h('span', {}, 'Items'), h('span', {}, 'Servings')),
        itemsEl,
        totalEl,
        ta,
        custom,
        field('Notes', notes),
        h(
          'div',
          { class: 'form-actions' },
          meal
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'btn btn-danger',
                  title: 'Delete meal',
                  onclick: confirmTap(async () => {
                    await del(`/api/saved-meals/${meal.id}`);
                    toast(`Deleted “${meal.name}”`, { type: 'info' });
                    close();
                    await refresh();
                  }, 'Delete?'),
                },
                icon('trash'),
              )
            : null,
          saveBtn,
        ),
      );
    });
  }

  /* ================================================================ Library */

  function drawLibrary() {
    const listEl = h('div', { class: 'list' });
    const countEl = h('span', { class: 'muted small' });
    const search = h('input', { type: 'search', placeholder: 'Search foods', value: state.libQuery, autocomplete: 'off', 'aria-label': 'Search foods' });
    function drawList() {
      const q = state.libQuery.trim().toLowerCase();
      const foods = q ? data.library.filter((f) => hasAll(f.name, q)) : data.library;
      countEl.textContent = `${foods.length} ${foods.length === 1 ? 'food' : 'foods'}`;
      if (!foods.length) {
        listEl.replaceChildren(empty('search', q ? 'No matches' : 'Your library is empty', q ? `Nothing called “${state.libQuery}” yet.` : 'Foods you log are learned here automatically.', h('div', { class: 'btn-row center' }, h('button', { type: 'button', class: 'btn btn-primary', onclick: () => foodForm(null, state.libQuery) }, icon('plus'), 'Add food'), !q && h('button', { type: 'button', class: 'btn', onclick: starterSheet }, icon('list'), 'Pick common foods'))));
        return;
      }
      listEl.replaceChildren(...foods.slice(0, 200).map(foodRow));
    }
    search.addEventListener(
      'input',
      debounce(() => {
        state.libQuery = search.value;
        drawList();
      }, 80),
    );
    drawList();
    contentEl.replaceChildren(
      h('div', { class: 'row' }, h('div', { class: 'grow fd-search' }, icon('search'), search), h('button', { type: 'button', class: 'btn btn-primary', onclick: () => foodForm(null, state.libQuery) }, icon('plus'), 'Add')),
      card({ class: 'fd-lib' }, h('div', { class: 'row between mb-1' }, countEl, h('span', { class: 'tiny faint' }, 'Sorted by how often & recently you eat them')), listEl),
    );
  }

  function foodRow(f) {
    const star = h(
      'button',
      {
        type: 'button',
        class: ['btn btn-icon btn-sm btn-ghost fd-star', { on: f.isStaple }],
        'aria-pressed': String(f.isStaple),
        'aria-label': f.isStaple ? `Unmark ${f.name} as staple` : `Mark ${f.name} as staple`,
        onclick: async () => {
          const next = !f.isStaple;
          f.isStaple = next;
          star.classList.toggle('on', next);
          star.setAttribute('aria-pressed', String(next));
          try {
            await patch(`/api/foods/${f.id}`, { isStaple: next });
            toast(next ? `${f.name} is a staple` : `${f.name} unstarred`, { type: 'info', ms: 1600 });
          } catch (err) {
            f.isStaple = !next;
            star.classList.toggle('on', !next);
            star.setAttribute('aria-pressed', String(!next));
            toast(err.message, { type: 'error' });
          }
        },
      },
      icon('star'),
    );
    return h(
      'div',
      { class: 'list-item fd-food' },
      star,
      h(
        'button',
        { type: 'button', class: 'li-main fd-food-main', onclick: () => foodForm(f) },
        h('span', { class: 'li-title' }, f.name),
        h('span', { class: 'li-sub' }, `${f.servingLabel}${f.servingGrams && !/\d\s*g\b/i.test(f.servingLabel) ? ` (${fmt(f.servingGrams)} g)` : ''} · ${macroText(f)}`),
      ),
      h('span', { class: 'li-end' }, h('b', { class: 'c-protein' }, `${fmt(f.proteinG, 1)} g`), h('span', { class: 'tiny faint fd-uses' }, f.useCount ? `${f.useCount}×` : 'new')),
      h('button', { type: 'button', class: 'btn btn-icon btn-sm btn-ghost fd-lib-log', 'aria-label': `Log ${f.name}`, title: `Log ${f.name}`, onclick: () => logFoodSheet(f) }, icon('plus')),
    );
  }

  /** Log a library food: slot, and an amount in servings or (with a serving weight) grams. */
  function logFoodSheet(f) {
    let slot = state.slot;
    const previewEl = h('div', { class: 'fd-preview' });
    const amount = amountPicker(1, () => preview());
    amount.setServingGrams(f.servingGrams);
    function preview() {
      const n = amount.get();
      previewEl.replaceChildren(
        h('span', { class: 'muted' }, `${servText(n)} ${f.servingLabel} · `),
        h('b', { class: 'c-protein' }, `${fmt(f.proteinG * n, 1)} g protein`),
        h('span', { class: 'muted' }, ` · ${fmt(f.kcal * n)} kcal · C ${fmt(f.carbsG * n, 1)} · F ${fmt(f.fatG * n, 1)}`),
      );
    }
    preview();
    openSheet(`Log ${f.name}`, (close) => {
      const btn = h('button', { type: 'submit', class: 'btn btn-primary btn-block' }, icon('plus'), 'Log');
      return h(
        'form',
        {
          class: 'stack',
          novalidate: true,
          onsubmit: (e) => {
            e.preventDefault();
            act(btn, async () => {
              const log = await post('/api/food/log', { date: state.date, mealSlot: slot, foodId: f.id, servings: amount.get() });
              buzz();
              toast(`${f.name} → ${SLOT_LABELS[slot]} (+${fmt(log.proteinG, 0)} g)`, { action: undoLog(log) });
              close();
            });
          },
        },
        h('div', { class: 'field' }, h('span', { class: 'label' }, 'Meal'), segmented(slotOptions.map(([value, label]) => ({ value, label })), slot, (v) => (slot = v), { class: 'block', label: 'Meal slot' })),
        h('div', { class: 'field' }, amountLabel(amount), amount.el),
        previewEl,
        btn,
      );
    });
  }

  function foodForm(food, presetName = '') {
    const name = h('input', { type: 'text', maxlength: 120, value: food?.name ?? presetName, required: true });
    const cat = select(CATEGORIES, food?.category ?? 'other');
    const serving = h('input', { type: 'text', maxlength: 60, value: food?.servingLabel ?? '', placeholder: '1 serving' });
    const grams = unitInput('g', { min: 0, value: food?.servingGrams ?? '' });
    const macros = macroInputs(food ? { kcal: food.kcal, proteinG: food.proteinG, carbsG: food.carbsG, fatG: food.fatG } : {});
    const staple = h('input', { type: 'checkbox', checked: !!food?.isStaple });
    let barcode = food?.barcode ?? null;
    const barcodeEl = h('div', { class: 'tiny faint' });
    const drawBarcode = () => barcodeEl.replaceChildren(...(barcode ? [icon('barcode', 'fd-inline-icon'), ` Barcode ${barcode}`] : []));
    drawBarcode();
    async function fillFrom(btn, ask) {
      btn.disabled = true;
      const p = await ask().finally(() => (btn.disabled = false));
      if (!p) return;
      if (p.source === 'library' && p.foodId !== food?.id) {
        toast(`Already in your library as ${p.name}`, { type: 'info' });
        return;
      }
      if (!food || !name.value.trim()) name.value = p.name;
      serving.value = p.servingLabel;
      grams.input.value = p.servingGrams ?? '';
      macros.set(p);
      barcode = p.barcode;
      drawBarcode();
      toast(`Filled in from ${ask === scanBarcode ? 'the barcode' : 'Open Food Facts'}: check, then save`, { type: 'info' });
    }
    const scanBtn = h('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: () => fillFrom(scanBtn, scanBarcode) }, icon('barcode'), food ? 'Rescan' : 'Scan barcode');
    const findBtn = h('button', { type: 'button', class: 'btn btn-outline btn-sm', onclick: () => fillFrom(findBtn, () => findOnline(name.value.trim())) }, icon('search'), 'Find online');
    openSheet(food ? 'Edit food' : 'Add food', (close) => {
      const saveBtn = h('button', { type: 'submit', class: 'btn btn-primary grow' }, icon('save'), food ? 'Save' : 'Add to library');
      return h(
        'form',
        {
          class: 'stack',
          onsubmit: (e) => {
            e.preventDefault();
            const n = name.value.trim();
            if (!n) return name.focus();
            const body = { name: n, category: cat.value, servingLabel: serving.value.trim() || '1 serving', servingGrams: numVal(grams.input), barcode, ...macros.read(), isStaple: staple.checked };
            act(saveBtn, async () => {
              if (food) await patch(`/api/foods/${food.id}`, body);
              else await post('/api/foods', body);
              toast(food ? `Updated ${n}` : `Added ${n}`);
              close();
            });
          },
        },
        h('div', { class: 'row wrap' }, findBtn, scanBtn, barcodeEl),
        field('Name', name),
        h('div', { class: 'form-grid' }, field('Category', cat), field('Serving weight', grams)),
        field('Serving label', serving, 'e.g. “1 scoop (30 g)” or “100 g”'),
        h('div', { class: 'label' }, 'Per serving'),
        macros.el,
        h('label', { class: 'check' }, staple, 'Staple (star: shows first and goes on the shopping list)'),
        food ? h('div', { class: 'tiny faint' }, food.useCount ? `Logged ${food.useCount}× · last ${food.lastUsedAt ? relDay(food.lastUsedAt.slice(0, 10), today()) : '—'}` : 'Not logged yet') : null,
        h(
          'div',
          { class: 'form-actions' },
          food
            ? h(
                'button',
                {
                  type: 'button',
                  class: 'btn btn-danger',
                  title: 'Delete food',
                  onclick: confirmTap(async () => {
                    await del(`/api/foods/${food.id}`);
                    toast(`Deleted ${food.name}`, { type: 'info' });
                    close();
                    await refresh();
                  }, 'Delete?'),
                },
                icon('trash'),
              )
            : null,
          saveBtn,
        ),
      );
    });
  }

  /* ---------------------------------------------------------------- first draw */

  drawHead();
  drawWeek();
  drawTotals();
  drawTabs();
  drawTab();
  if (ctx.query.get('starter')) {
    ctx.setQuery({ starter: null });
    starterSheet();
  }
}
