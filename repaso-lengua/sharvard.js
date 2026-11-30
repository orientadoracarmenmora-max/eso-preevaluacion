
let model, config, phonemizer;
const phonemizerBase = 'https://cdn.jsdelivr.net/npm/@diffusionstudio/piper-wasm@1.0.0/build/';
const runtimeBase = 'https://cdn.jsdelivr.net/npm/onnxruntime-web@1.17.3/dist/';
const voiceBase = 'https://huggingface.co/rhasspy/piper-voices/resolve/main/es/es_ES/';
const models = {
  piper: 'sharvard/medium/es_ES-sharvard-medium.onnx'
};
let phrases = [];

async function fetchModel(url) {
  let cache;
  try {
    cache = await self.caches.open('piper-sharvard-v1');
    const saved = await cache.match(url);
    if (saved) return { response: saved, save: async () => {} };
  } catch (error) {
    console.warn('Piper: almacenamiento no disponible', error);
  }
  const response = await fetch(url);
  if (!response.ok) throw new Error('Descarga de Piper: ' + response.status);
  const copy = cache ? response.clone() : null;
  return {
    response,
    async save() {
      if (!copy) return;
      try {
        await cache.put(url, copy);
      } catch (error) {
        console.warn('Piper: no se pudo guardar la voz', error);
      }
    }
  };
}

async function readVoiceModel(response) {
  const total = Number(response.headers.get('content-length'));
  if (!total || !response.body) return response.arrayBuffer();
  const reader = response.body.getReader();
  const chunks = [];
  let loaded = 0;
  let lastPercent = -1;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    loaded += value.byteLength;
    const percent = Math.min(99, Math.floor(loaded * 100 / total));
    if (percent !== lastPercent) {
      lastPercent = percent;
      self.postMessage({ percent });
    }
  }
  return new Blob(chunks).arrayBuffer();
}

let pending = Promise.resolve();
self.onmessage = ({ data }) => {
  pending = pending.then(() => synthesize(data));
};

async function synthesize({ segments, speed, id, modelKey }) {
  try {
    if (!model) {
      const modelUrl = voiceBase + models[modelKey];
      importScripts(runtimeBase + 'ort.wasm.min.js',
        'https://cdn.jsdelivr.net/gh/piper-tts/piper-tts.github.io@main/vendor/phonemize/piper_phonemize.js');
      ort.env.wasm.wasmPaths = runtimeBase;
      ort.env.wasm.numThreads = 1;
      const [voiceFile, settings] = await Promise.all([fetchModel(modelUrl), fetchModel(modelUrl + '.json')]);
      const [modelBytes, voiceConfig] = await Promise.all([
        readVoiceModel(voiceFile.response),
        settings.response.json(),
        voiceFile.save(),
        settings.save()
      ]);
      self.postMessage({ percent: 100 });
      config = voiceConfig;
      model = await ort.InferenceSession.create(modelBytes, { executionProviders: ['wasm'] });
      phonemizer = await createPiperPhonemize({
        locateFile: file => phonemizerBase + file,
        print: line => phrases.push(JSON.parse(line))
      });
    }
    const eos = config.phoneme_id_map['$'][0];
    const samples = [];
    for (const { text, pause } of segments) {
      phrases = [];
      phonemizer.callMain(['--espeak_data', '/espeak-ng-data', '--language', config.espeak.voice,
        '--input', JSON.stringify([{ text }])]);
      const ids = phrases.flatMap(phrase => phrase.phoneme_ids);
      for (let start = 0; start < ids.length;) {
        const end = ids.indexOf(eos, start);
        const sentence = ids.slice(start, end < 0 ? ids.length : end + 1);
        start += sentence.length;
        const inputs = {
          input: new ort.Tensor('int64', BigInt64Array.from(sentence, BigInt), [1, sentence.length]),
          input_lengths: new ort.Tensor('int64', [BigInt(sentence.length)], [1]),
          scales: new ort.Tensor('float32', [config.inference.noise_scale, config.inference.length_scale / speed, config.inference.noise_w], [3]),
        };
        if (config.num_speakers > 1) inputs.sid = new ort.Tensor('int64', [1n], [1]);
        const { output } = await model.run(inputs);
        samples.push(new Float32Array(output.data));
      }
      if (ids.length) samples.push(new Float32Array(Math.round(config.audio.sample_rate * pause / 1000)));
    }
    if (!samples.length) throw new Error('Piper no produjo audio.');
    const pcm = new Float32Array(samples.reduce((length, chunk) => length + chunk.length, 0));
    let offset = 0;
    for (const chunk of samples) {
      pcm.set(chunk, offset);
      offset += chunk.length;
    }
    self.postMessage({ id, pcm, sampleRate: config.audio.sample_rate }, [pcm.buffer]);
  } catch (error) {
    self.postMessage({ id, error: String(error) });
  }
}
