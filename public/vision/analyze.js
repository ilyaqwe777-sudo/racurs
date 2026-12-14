// A short-lived worker. Only bundled, same-origin model files are requested.
// Declare the global expected by the bundled regenerator runtime under a strict CSP.
self.regeneratorRuntime = undefined;
importScripts('/vision/tf.min.cjs');
self.onmessage = async ({ data }) => {
  try {
    const [{ extractor }, manifest, weights] = await Promise.all([
      import('./features.js'),
      fetch('/vision/net.json').then(r => r.json()),
      fetch('/vision/weights.bin').then(r => r.arrayBuffer()),
    ]);
    const describe = await extractor(self.tf, manifest, weights);
    const vector = describe(data);
    self.postMessage(vector, [vector.buffer]);
  } catch {
    self.postMessage(null);
  }
};
