/**
 * Glass
 *
 * What a market is made of: a glass marble with the market's picture inside, and the
 * ring around it that shows the chance. Both are drawn by small shaders, so they are
 * sharp at any distance, and cheap enough for fifty of them in a headset.
 */

import * as THREE from 'three';

// ---- Pictures ---------------------------------------------------------------

const PICTURE_SIZE = 256;
const pictures = new Map(); // url -> { texture, failed }

/** The picture as a square texture. Null while it is loading, or if it can't be had. */
export function getPicture(url) {
  if (!url) return null;
  if (!pictures.has(url)) {
    const entry = { texture: null, failed: false };
    pictures.set(url, entry);
    loadPicture(url).then(
      (texture) => {
        if (pictures.get(url) === entry) entry.texture = texture;
        else texture.dispose(); // its market left in the meantime
      },
      () => { entry.failed = true; }, // the marble stays plain glass
    );
  }
  return pictures.get(url).texture;
}

/** Let go of the pictures that aren't in this list, and give failed ones another chance. */
export function keepPictures(urls) {
  const wanted = new Set(urls);
  for (const [url, { texture, failed }] of pictures) {
    if (wanted.has(url) && !failed) continue;
    texture?.dispose();
    pictures.delete(url);
  }
}

async function loadPicture(url) {
  const image = new Image();
  image.src = url;
  await image.decode();

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = PICTURE_SIZE;
  const ctx = canvas.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  const { naturalWidth: w, naturalHeight: h } = image;
  const scale = PICTURE_SIZE / Math.min(w, h);
  // Fill the square. What a tall picture shows is usually a face, near the top.
  ctx.drawImage(image, (PICTURE_SIZE - w * scale) / 2, (PICTURE_SIZE - h * scale) * 0.2, w * scale, h * scale);

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 4;
  texture.wrapS = texture.wrapT = THREE.MirroredRepeatWrapping;
  return texture;
}

// ---- Marble -----------------------------------------------------------------

// Everything happens in a frame that looks at the eye from the middle of the marble, so
// the picture always faces the viewer. In a headset each eye gets its own.
const marbleVertex = /* glsl */ `
  varying vec3 vPoint;
  varying vec3 vView;
  void main() {
    vec3 eye = transpose(mat3(modelMatrix)) * (cameraPosition - modelMatrix[3].xyz)
      / dot(modelMatrix[0].xyz, modelMatrix[0].xyz);
    vec3 forward = normalize(eye);
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), forward));
    mat3 toEye = transpose(mat3(right, cross(forward, right), forward));
    vPoint = toEye * position;
    vView = toEye * (position - eye);
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const marbleFragment = /* glsl */ `
  uniform sampler2D picture;
  uniform float pictured; // 0 = plain glass, 1 = the picture has faded in
  uniform vec3 tint;      // the color of the chance
  uniform float light;    // below 1 when faded back
  uniform float pulse;    // glow of a trade
  varying vec3 vPoint;
  varying vec3 vView;

  // The picture stands just behind the middle of the marble. The closer it is to the middle,
  // the more the glass enlarges its centre and squeezes the rest towards the edge.
  const float DEPTH = 0.08;
  const float REACH = 0.82; // the part of it that fits before it starts to mirror, at the very edge

  /** Where a ray that enters the glass here meets the picture. */
  vec4 pictureAt(vec3 view, vec3 normal, float index) {
    vec3 ray = refract(view, normal, 1.0 / index);
    vec2 hit = normal.xy + ray.xy * (normal.z + DEPTH) / max(-ray.z, 0.1);
    return texture2D(picture, hit / REACH * 0.5 + 0.5);
  }

  void main() {
    vec3 normal = normalize(vPoint);
    vec3 view = normalize(vView);
    float rim = 1.0 - clamp(dot(-view, normal), 0.0, 1.0);

    // Glass bends blue a little more than red, which shows as a thin fringe near the edge
    vec4 middle = pictureAt(view, normal, 1.5);
    vec3 seen = vec3(pictureAt(view, normal, 1.485).r, middle.g, pictureAt(view, normal, 1.515).b);
    vec3 glass = tint * (0.55 + 0.45 * normal.y * normal.z);
    vec3 color = mix(glass, seen, middle.a * pictured);

    // Darker towards the edge, where there is more glass to look through, except below:
    // that is where a marble gathers the light from above
    color *= 1.0 - 0.8 * smoothstep(0.1, 0.8, rim);
    float gathered = pow(max(dot(normal, vec3(0.12, -0.8, 0.58)), 0.0), 7.0) * smoothstep(0.1, 0.5, rim);
    color += (color * 1.6 + tint * 0.25) * gathered;
    color += vec3(0.5, 0.68, 1.0) * 0.5 * pow(rim, 3.5); // the edge reflects the sky

    // A wide window reflected along the top left edge, and a glint of it opposite
    vec3 mirrored = reflect(view, normal);
    vec3 window = vec3(-0.52, 0.85, -0.05);
    vec3 across = normalize(cross(window, vec3(0.0, 0.0, 1.0)));
    vec3 up = cross(across, window);
    float ahead = dot(mirrored, window);
    vec2 pane = abs(vec2(dot(mirrored, across), dot(mirrored, up)) / max(ahead, 0.01));
    float shine = step(0.0, ahead) * smoothstep(0.8, 0.35, pane.x) * smoothstep(0.42, 0.16, pane.y);
    float glint = smoothstep(0.93, 1.0, dot(normal, vec3(0.6, -0.6, 0.53)));
    color += shine * 0.6 + glint * 0.18;

    // Only a trade may go brighter than white: that is what the bloom picks up
    gl_FragColor = vec4((min(color, 1.0) * (1.0 + pulse) + tint * pulse * 0.25) * light, 1.0);
    #include <colorspace_fragment>
  }
`;

const blank = new THREE.DataTexture(new Uint8Array(4), 1, 1);
blank.needsUpdate = true;

export function marbleMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: marbleVertex,
    fragmentShader: marbleFragment,
    uniforms: {
      picture: { value: blank },
      pictured: { value: 0 },
      tint: { value: new THREE.Color() },
      light: { value: 1 },
      pulse: { value: 0 },
    },
    toneMapped: false,
  });
}

// ---- Ring -------------------------------------------------------------------

const ringVertex = /* glsl */ `
  varying vec2 vPoint;
  void main() {
    vPoint = uv * 2.0 - 1.0;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const ringFragment = /* glsl */ `
  uniform float chance;  // how much of the circle is filled, clockwise from the top
  uniform float width;
  uniform vec3 track;
  uniform vec3 fill;
  uniform float opacity;
  uniform float mark;    // where another exchange puts the chance, or below 0 for nowhere
  uniform vec3 markInk;
  uniform vec3 markEdge;
  varying vec2 vPoint;

  const float RADIUS = 0.9;
  const float TURN = 6.2831853;

  void main() {
    float radius = length(vPoint);
    float soft = fwidth(radius);
    float circle = abs(radius - RADIUS);

    float angle = mod(atan(vPoint.x, vPoint.y) + TURN, TURN);
    float end = chance * TURN;
    float caps = min(distance(vPoint, vec2(0.0, RADIUS)), distance(vPoint, RADIUS * vec2(sin(end), cos(end))));
    float arc = angle < end ? circle : caps;

    float onTrack = 1.0 - smoothstep(width - soft, width + soft, circle);
    float filled = chance > 0.0 ? 1.0 - smoothstep(width - soft, width + soft, arc) : 0.0;
    vec3 color = mix(track, fill, filled);
    float alpha = max(onTrack, filled);

    if (mark >= 0.0) { // a tick across the ring, with a dark edge to stand out from the palest blue
      vec2 out_ = vec2(sin(mark * TURN), cos(mark * TURN));
      vec2 tick = vec2(max(abs(dot(vPoint, out_) - RADIUS) - 0.055, 0.0), dot(vPoint, vec2(out_.y, -out_.x)));
      float far = length(tick);
      float ink = 1.0 - smoothstep(0.024 - soft, 0.024 + soft, far);
      float edge = 1.0 - smoothstep(0.045 - soft, 0.045 + soft, far);
      color = mix(mix(color, markEdge, edge), markInk, ink);
      alpha = max(alpha, edge);
    }

    alpha *= opacity;
    if (alpha < 0.004) discard;
    gl_FragColor = vec4(color, alpha);
    #include <colorspace_fragment>
  }
`;

export function ringMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: ringVertex,
    fragmentShader: ringFragment,
    uniforms: {
      chance: { value: 0 },
      width: { value: 0 },
      track: { value: new THREE.Color() },
      fill: { value: new THREE.Color() },
      opacity: { value: 1 },
      mark: { value: -1 },
      markInk: { value: new THREE.Color('#ffffff') },
      markEdge: { value: new THREE.Color('#0b1430') },
    },
    transparent: true,
    depthWrite: false,
    toneMapped: false,
  });
}
