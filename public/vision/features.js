// Fixed 224×224 sRGB input. The first 512 components are MobileNet activations.
// Palette and spatial features are independent of the subject embedding.
export const side = 224;
const dim = 512;
const cells = 4;
const area = (side / cells) ** 2;
const palette = 64;
export const size = dim + palette + 4 * cells * cells;

export async function extractor(tf, manifest, weightData) {
  await tf.setBackend('cpu');
  const model = await tf.loadLayersModel(tf.io.fromMemory({ ...manifest, weightData }));
  return rgb => {
    if (rgb.length !== side * side * 3) throw new Error('Invalid RGB data');
    const vector = tf.tidy(() => {
      const x = tf.tensor4d(rgb, [1, side, side, 3]).div(127.5).sub(1);
      return model.predict(x).dataSync();
    });
    const output = new Uint8Array(size);
    const peak = Math.max(...vector) || 1;
    for (let i = 0; i < dim; i++) output[i] = Math.round(vector[i] * 255 / peak);
    style(rgb, output);
    return output;
  };
}

function style(rgb, output) {
  const hist = new Float64Array(palette);
  const grid = new Float64Array(4 * cells * cells);
  // Interpolate neighbouring bins to keep small exposure shifts continuous.
  const clamp = x => Math.min(2.99999, Math.max(0, x));
  for (let i = 0; i < side * side; i++) {
    const r = rgb[3*i], g = rgb[3*i+1], b = rgb[3*i+2];
    const y = 0.299*r + 0.587*g + 0.114*b;
    const k = 4 * (Math.floor(i / (side * side / cells)) * cells + Math.floor((i % side) * cells / side));
    grid[k] += r;
    grid[k+1] += g;
    grid[k+2] += b;
    grid[k+3] += y*y;
    const light = clamp(y / 85), warm = clamp(1.5 + (r-b)/95), tint = clamp(1.5 + (g-(r+b)/2)/65);
    const index = Math.floor(light)*16 + Math.floor(warm)*4 + Math.floor(tint);
    const a = light % 1, c = warm % 1, d = tint % 1;
    for (let h=0; h<8; h++) {
      hist[index + (h&4)*4 + (h&2)*2 + (h&1)] += (h&4 ? a : 1-a) * (h&2 ? c : 1-c) * (h&1 ? d : 1-d);
    }
  }
  for (let i=0; i<palette; i++) output[dim+i] = Math.round(255 * Math.sqrt(hist[i]) / side);
  for (let k=0; k<grid.length; k+=4) {
    const mean = (0.299*grid[k] + 0.587*grid[k+1] + 0.114*grid[k+2]) / area;
    const idx = dim + palette + k;
    for (let i=0; i<3; i++) output[idx+i] = Math.round(grid[k+i] / area);
    output[idx+3] = Math.round(2*Math.sqrt(Math.max(0,grid[k+3]/area - mean*mean)));
  }
}

function cosine(a,b,start,end) {
  let ab=0, aa=0, bb=0;
  for (let i=start; i<end; i++) {
    aa+=a[i]*a[i];
    bb+=b[i]*b[i];
    ab+=a[i]*b[i];
  }
  return aa && bb ? Math.min(1, ab/Math.sqrt(aa*bb)) : Number(aa===bb);
}
export function similarity(a,b,mode) {
  const subject = cosine(a,b,0,dim);
  const color = cosine(a,b,dim,dim+palette);
  let delta = 0;
  for (let i=dim+palette; i<size; i++) delta += (a[i]-b[i])**2;
  const composition = Math.exp(-Math.sqrt(delta/(size-dim-palette))/85);
  if (mode === 'light') return .16*subject + .56*color + .28*composition;
  if (mode === 'subject') return .85*subject + .08*color + .07*composition;
  return .57*subject + .25*color + .18*composition;
}

export function matches(profiles, reference, vectors, mode) {
  const result = new Map();
  for (const profile of profiles) {
    let best;
    profile.portfolio.forEach((url,index) => {
      const v = vectors.get(url);
      if (v?.length !== size) return;
      const score = similarity(reference, v, mode);
      if (!best || score > best.score) best = { score, index, url };
    });
    if (best) result.set(profile.id, best);
  }
  return result;
}
