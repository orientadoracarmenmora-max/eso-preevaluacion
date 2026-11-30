import topics from './temas.mjs?v=continuar';
import {createPhononReader} from './phonon-reader.mjs?v=20261127';

const element = id => document.getElementById(id);
const buttons = [...document.querySelectorAll('[data-tema]')];
const speech = window.speechSynthesis;
let topic = null;
let pageIndex = 0;
let playback = 0;
let level = 'explanation';
const levelLabels = {
  original: 'Texto original',
  explanation: 'Explicación guiada',
  essential: 'Ideas esenciales'
};

function selectedText(page) {
  return page[level] || page.explanation;
}

let paused = false;
let waitingToContinue;
let activeEngine;
let phononPlayback;
let phononContext;
const phonon = createPhononReader({report(message) {
  element('voz-ayuda').textContent = message === 'Voces de Phonon listas.' ? '' : message;
}});

function setPaused(value) {
  paused = value;
  const button = element('pausar');
  const label = value ? 'Continuar lectura' : 'Pausar lectura';
  button.setAttribute('aria-label', label);
  button.title = label;
  element('pausa-icono').setAttribute('d', value ? 'M8 5l12 7-12 7z' : 'M7 5h4v14H7zm6 0h4v14h-4z');
}

function stop() {
  playback++;
  phononPlayback?.abort();
  phononPlayback = null;
  phononContext = null;
  waitingToContinue = null;
  activeEngine = null;
  setPaused(false);
  element('pausar').disabled = true;
  if (speech?.paused) speech.resume();
  clearTimeout(piperTimeout);
  if (piperSource) {
    piperSource.onended = null;
    piperSource.stop();
    piperSource.disconnect();
    piperSource = null;
  }
  speech?.cancel();
  element('detener').disabled = true;
}

function voices() {
  return (speech?.getVoices() ?? []).filter(voice => /^es(?:[-_]|$)/i.test(voice.lang) && !/(?:^|[-_])mx(?:[-_]|$)/i.test(voice.lang) && !/\bm[eé]xic[oa]s?\b/i.test(voice.name));
}

let piperWorker;
let piperContext;
let piperSource;
let piperTimeout;

function speakPiper(text, segments, sequence) {
  const fallback = () => {
    if (sequence !== playback) return;
    stop();
    speak(text, 'local');
  };
  try {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    piperContext ||= new AudioContext();
    const ready = piperContext.resume();
    ready.catch(fallback);
    piperWorker ||= new Worker('./sharvard.js?v=pausas');
    const status = element('voz-ayuda');
    status.textContent = 'Cargando la voz Piper Sharvard…';
    element('detener').disabled = false;
    piperWorker.onerror = fallback;
    piperWorker.onmessage = async ({ data }) => {
      if (sequence !== playback || data.id !== sequence) return;
      if (data.error) return fallback();
      try {
        await ready;
        if (sequence !== playback) return;
        clearTimeout(piperTimeout);
        const buffer = piperContext.createBuffer(1, data.pcm.length, data.sampleRate);
        buffer.copyToChannel(data.pcm, 0);
        piperSource = piperContext.createBufferSource();
        piperSource.buffer = buffer;
        piperSource.connect(piperContext.destination);
        piperSource.onended = () => {
          if (sequence === playback) {
            stop();
            status.textContent = '';
          }
        };
        activeEngine = 'piper';
        element('pausar').disabled = false;
        piperSource.start();
        status.textContent = 'Leyendo con Piper Sharvard…';
      } catch {
        fallback();
      }
    };
    piperTimeout = setTimeout(fallback, 90000);
    piperWorker.postMessage({ id: sequence, modelKey: 'piper', segments, speed: Number(element('ritmo').value) });
  } catch {
    fallback();
  }
}

async function speakPhonon(text, name, sequence) {
  try {
    const Audio = window.AudioContext || window.webkitAudioContext;
    phononContext = new Audio();
    const controller = new AbortController();
    phononPlayback = controller;
    activeEngine = 'phonon';
    element('detener').disabled = false;
    element('pausar').disabled = false;
    await phonon.play(text, name, Number(element('ritmo').value), controller.signal, phononContext);
    if (sequence === playback) {
      stop();
      element('voz-ayuda').textContent = '';
    }
  } catch {
    if (sequence === playback) speak(text, 'local');
  }
}

function speak(text, override) {
  if (!text.trim()) return;
  text = text.replace(/([^.!?…:;\s])[^\S\n]*\n(?=\s*\p{Lu}[\p{L} /-]{0,45}:)/gu, '$1. ')
    .replace(/\s+/g, ' ').trim().replace(/\bimborr\s+able\b/gi, 'imborrable')
    .replace(/\b(siglos?)[ \t]+(XVIII|XIX)\b/gi, (_, century, numeral) =>
      century + ' ' + (numeral.toUpperCase() === 'XIX' ? 'diecinueve' : 'dieciocho'));
  stop();
  const preference = override ?? element('selector-voz').value;
  const available = voices();
  const google = available.find(item => /google/i.test(item.name) && /^es[-_]es$/i.test(item.lang))
    ?? available.find(item => /google/i.test(item.name));
  const selected = preference === 'auto' ? (google ? 'google' : 'phonon:Guillermo') : preference;
  if (selected.startsWith('phonon:')) {
    void speakPhonon(text, selected.slice(7), playback);
    return;
  }
  if (!speech && selected !== 'piper') {
    element('voz-ayuda').textContent = 'La voz del dispositivo no está disponible.';
    return;
  }
  const sentences = new Intl.Segmenter('es', { granularity: 'sentence' }).segment(text);
  const segments = Array.from(sentences, ({ segment }) =>
    (segment.match(/[^:]+(?::|$)/g) ?? []).map(part => ({
      text: part.trim(),
      pause: part.trim().endsWith(':') ? 270 : 450,
    }))
  ).flat();
  if (selected === 'piper') {
    speakPiper(text, segments, playback);
    return;
  }
  const voice = selected === 'google'
    ? google ?? available[0]
    : available.find(item => item.localService && /^es-es$/i.test(item.lang)) ?? available[0];
  const chunks = segments.flatMap(segment => {
    const parts = segment.text.match(/.{1,185}(?:\s+|$)|\S+/gs) ?? [];
    return parts.map((part, index) => ({ text: part.trim(), pause: index === parts.length - 1 ? segment.pause : 0 }));
  });
  const sequence = playback;
  function next() {
    if (sequence !== playback) return;
    if (paused) {
      waitingToContinue = next;
      return;
    }
    if (!chunks.length) {
      stop();
      element('voz-ayuda').textContent = '';
      return;
    }
    const chunk = chunks.shift();
    const utterance = new SpeechSynthesisUtterance(chunk.text);
    utterance.lang = voice?.lang ?? 'es-ES';
    if (voice) utterance.voice = voice;
    utterance.rate = Number(element('ritmo').value);
    utterance.onend = () => {
      if (chunk.pause && chunks.length) window.setTimeout(next, chunk.pause);
      else next();
    };
    utterance.onerror = () => {
      if (sequence !== playback) return;
      stop();
      element('voz-ayuda').textContent = 'La voz no pudo reproducirse en este dispositivo.';
    };
    speech.speak(utterance);
  }
  activeEngine = 'browser';
  element('pausar').disabled = false;
  element('voz-ayuda').textContent = 'Reproduciendo…';
  element('detener').disabled = false;
  next();
}

function render() {
  stop();
  const page = topic.pages[pageIndex];
  element('visor').hidden = false;
  element('titulo').textContent = topic.title;
  element('posicion').textContent = (pageIndex + 1) + ' de ' + topic.pages.length;
  element('anterior').disabled = pageIndex === 0;
  element('siguiente').disabled = pageIndex === topic.pages.length - 1;
  const image = new Image();
  image.src = page.image;
  image.alt = '';
  image.width = 960;
  element('visual').replaceChildren(image);
  element('original').textContent = page.original;
  element('explicacion').textContent = selectedText(page);
  element('nivel-activo').textContent = levelLabels[level];
  element('resultado').hidden = false;
  element('escuchar').disabled = !speech && !(window.AudioContext || window.webkitAudioContext);
  element('voz-ayuda').textContent = element('escuchar').disabled ? 'La lectura en voz alta depende del navegador.' : '';
  element('estado').textContent = element('posicion').textContent;
}

buttons.forEach((button, index) => button.addEventListener('click', () => {
  topic = topics[index];
  pageIndex = 0;
  buttons.forEach(item => item.setAttribute('aria-pressed', String(item === button)));
  element('cerrar').hidden = false;
  render();
  element('titulo').focus();
}));
element('cerrar').onclick = () => {
  stop();
  topic = null;
  element('visor').hidden = true;
  element('cerrar').hidden = true;
  element('estado').textContent = '';
  buttons.forEach(item => item.setAttribute('aria-pressed', 'false'));
  buttons[0].focus();
};
element('anterior').onclick = () => { if (topic && pageIndex > 0) { pageIndex--; render(); } };
element('siguiente').onclick = () => { if (topic && pageIndex < topic.pages.length - 1) { pageIndex++; render(); } };
element('escuchar').onclick = () => { if (topic) speak(selectedText(topic.pages[pageIndex])); };
element('pausar').onclick = () => {
  if (!activeEngine) return;
  setPaused(!paused);
  if (activeEngine === 'piper' || activeEngine === 'phonon') {
    const audio = activeEngine === 'phonon' ? phononContext : piperContext;
    const sequence = playback;
    const action = paused ? audio.suspend() : audio.resume();
    action.catch(() => {
      if (sequence !== playback) return;
      stop();
      element('voz-ayuda').textContent = 'No se pudo cambiar el estado de la lectura.';
    });
  } else if (paused) {
    if (speech.speaking) speech.pause();
  } else {
    if (speech.paused) speech.resume();
    const next = waitingToContinue;
    waitingToContinue = null;
    next?.();
  }
  element('voz-ayuda').textContent = paused ? 'Lectura en pausa.' : 'Reproduciendo…';
};
element('detener').onclick = () => { stop(); element('voz-ayuda').textContent = 'Lectura detenida.'; };
for (const name of ['original', 'explicacion']) {
  const button = element('ver-' + name);
  const panel = element('texto-' + name);
  button.onclick = () => {
    panel.hidden = !panel.hidden;
    button.setAttribute('aria-expanded', String(!panel.hidden));
  };
}
for (const [id, attribute] of [['tamano','tamano'],['contraste','contraste']]) {
  element(id).onchange = () => { document.documentElement.dataset[attribute] = element(id).value; };
}
element('niveles').addEventListener('change', event => {
  if (event.target.name !== 'nivel' || !Object.hasOwn(levelLabels, event.target.value)) return;
  level = event.target.value;
  if (topic) {
    render();
    element('estado').textContent = levelLabels[level] + '. ' + element('posicion').textContent;
  }
});
element('selector-voz').onchange = () => {
  stop();
  element('voz-ayuda').textContent = '';
};
window.addEventListener('pagehide', stop);

const voiceStatus = element('voz-ayuda');
const accessibilityVoiceStatus = element('voz-accesibilidad');
new MutationObserver(() => {
  accessibilityVoiceStatus.textContent = voiceStatus.textContent;
  accessibilityVoiceStatus.hidden = !voiceStatus.textContent;
}).observe(voiceStatus, { childList: true, characterData: true, subtree: true });

void phonon.preload().catch(() => {});

document.getElementById('reading-info').addEventListener('click', () => {
  document.getElementById('reading-credits').showModal();
});
