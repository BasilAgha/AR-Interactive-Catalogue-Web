// Camera try-on: headphones follow your head, the watch your wrist, the shoes your foot.
// Everything runs on the device; no camera pictures are uploaded.
import { THREE, GLTFLoader, RoomEnvironment, FilesetResolver, FaceLandmarker } from './engine.js';

const here = (path) => new URL(path, import.meta.url).href;
const V = new URL(import.meta.url).search; // same version stamp as this file
const v3 = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);

// Hides whatever is behind a body part: it draws depth only.
const occluder = (geometry) => {
  const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ colorWrite: false }));
  mesh.renderOrder = -1;
  return mesh;
};

// The headphones are modelled folded in. Open them to the shape they take on a head:
// cups upright and either side of the ears, band close over the hair. Model metres, ears along z.
function openHeadphones(model) {
  const { smoothstep } = THREE.MathUtils;
  model.updateMatrixWorld(true);
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.geometry = o.geometry.clone();
    const p = o.geometry.attributes.position;
    const point = v3();
    const back = o.matrixWorld.clone().invert();
    for (let i = 0; i < p.count; i++) {
      point.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld);
      const { y } = point;
      const lean = Math.max(0, 0.085 - y) * 0.36; // stands the cups up
      const spread = 0.039 - 0.030 * smoothstep(y, 0.075, 0.125); // cups move out more than the band
      point.z += Math.sign(point.z) * (lean + spread) * smoothstep(Math.abs(point.z), 0, 0.03);
      if (y > 0.09) point.y = 0.09 + (y - 0.09) * 0.75; // band down onto the head
      point.applyMatrix4(back);
      p.setXYZ(i, point.x, point.y, point.z);
    }
    p.needsUpdate = true;
  });
}

// Middle of a line between the ears, in the face tracker's head space (centimetres).
const EARS = [0, -0.5, -6];

const PRODUCTS = {
  aero: {
    tracker: FaceLandmarker, model: 'face_landmarker.task', facing: 'user',
    hint: 'Look at the camera so your whole head is in the picture.',
    options: { numFaces: 1, outputFacialTransformationMatrixes: true },
    perspective: 63, // the camera the face tracker assumes, so turning your head looks right
    // One "slot" per thing to place; headphones have one. Its origin is between the ears.
    build(source) {
      openHeadphones(source);
      const slot = new THREE.Group();
      source.position.set(0, -0.038, 0); // origin between the two ear cups
      const turned = new THREE.Group();
      turned.rotation.y = Math.PI / 2; // ear to ear runs along x
      turned.scale.setScalar(100); // metres to centimetres
      turned.add(source);
      const head = occluder(new THREE.SphereGeometry(1, 40, 28));
      head.scale.set(7.3, 11, 11.5);
      head.position.set(0, 1.5, -4);
      slot.add(turned, head);
      return [slot];
    },
    solve(result) {
      const found = result.facialTransformationMatrixes?.[0];
      if (!found) return [null];
      const position = v3(), quaternion = new THREE.Quaternion(), scale = v3();
      const matrix = new THREE.Matrix4().fromArray(found.data);
      matrix.decompose(position, quaternion, scale);
      return [{ position: v3(...EARS).applyMatrix4(matrix), quaternion, scale: scale.x }];
    },
  },
  nexus: {
    frame: 'wrist', // wrist tracking is a separate page, see lib/wrist
    hint: 'Hold your hand up to the camera, fingers pointing up, either side, with your wrist in the picture.',
  },
  stride: {
    frame: 'foot', // foot tracking is a separate page, see lib/foot
    hint: 'Point the camera down at one foot from behind, toes towards the top of the screen. Hold it far enough that the foot fills about a third.',
  },
};

const problem = (error) => {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    return "This browser can't open the camera. Use Safari on iPhone or Chrome on Android, not a browser inside another app.";
  }
  if (error?.name === 'NotAllowedError') return 'Camera access is blocked. Allow the camera for this site, then try again.';
  if (error?.name === 'NotFoundError') return 'No camera was found on this device.';
  if (error?.name === 'NotReadableError') return 'Another app is using the camera. Close it and try again.';
  return "Try-on couldn't start. Check your connection and try again.";
};

let engineFiles;

// `finishes(material)` applies the chosen colours; `onClose` runs when the person leaves.
export function openTryOn({ id, name, modelUrl, options, onClose }) {
  const product = PRODUCTS[id];
  const root = document.createElement('div');
  root.className = 'tryon';
  root.setAttribute('role', 'dialog');
  root.setAttribute('aria-label', `Try on ${name}`);
  root.innerHTML = `
    <div class="tryon-stage"><video playsinline muted></video><canvas></canvas></div>
    <div class="tryon-top"><button type="button" data-do="close">✕ Close</button><button type="button" data-do="flip">Switch camera</button></div>
    <div class="tryon-bottom">
      <p role="status">Getting ready…</p>
      <div class="tryon-options"></div>
      <div class="tryon-size"><button type="button" data-do="smaller" aria-label="Smaller">−</button><span>Size</span><button type="button" data-do="bigger" aria-label="Bigger">+</button></div>
    </div>`;
  document.body.append(root);

  const [stage, video, canvas, status] = ['.tryon-stage', 'video', 'canvas', '[role=status]'].map((s) => root.querySelector(s));
  let stream, tracker, renderer, frame, facing = product.facing, size = 1, closed = false, mixer;
  let materials = [];

  const say = (text) => { if (status.textContent !== text) status.textContent = text; };

  async function camera() {
    stream?.getTracks().forEach((t) => t.stop());
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: facing, width: { ideal: 1280 }, height: { ideal: 720 } } });
    if (closed) return stream.getTracks().forEach((t) => t.stop());
    video.srcObject = stream;
    await video.play();
    // Front and laptop cameras should behave like a mirror.
    stage.classList.toggle('mirror', stream.getVideoTracks()[0].getSettings().facingMode !== 'environment');
  }

  async function createTracker() {
    engineFiles ??= await FilesetResolver.forVisionTasks(here('./wasm'));
    const settings = (delegate) => ({ baseOptions: { modelAssetPath: here(`./models/${product.model}`), delegate }, runningMode: 'VIDEO', ...product.options });
    try {
      return await product.tracker.createFromOptions(engineFiles, settings('GPU'));
    } catch {
      return product.tracker.createFromOptions(engineFiles, settings('CPU'));
    }
  }

  // Watch and shoes: hand the camera and drawing over to their tracking page.
  let trackingPage, pageReady = false;
  const toPage = (message) => trackingPage?.contentWindow?.postMessage(message, location.origin);
  function startPage() {
    root.querySelector('[data-do=flip]').hidden = product.frame === 'foot';
    const query = new URLSearchParams({ v: V, model: new URL(modelUrl, location.href).href });
    trackingPage = Object.assign(document.createElement('iframe'), { src: `${here(`../${product.frame}/index.html`)}?${query}`, allow: 'camera', title: 'Camera' });
    stage.replaceChildren(trackingPage);
    say('Loading tracking. The first time takes a moment…');
  }
  function fromPage({ source, data }) {
    if (source !== trackingPage?.contentWindow || data?.from !== 'tracker') return;
    if (data.ready) {
      pageReady = true;
      toPage({ size });
      options.all.filter((o) => o.texture && o.button.getAttribute('aria-pressed') === 'true').forEach(applyFinish);
      say(product.hint);
    }
    if (data.found !== undefined && pageReady) say(data.found ? '' : product.hint);
    if (data.error) say(data.error === 'camera' ? "The camera couldn't start. Allow camera access, then try again." : "The product didn't load. Check your connection and try again.");
  }

  async function start() {
    if (product.frame) {
      addEventListener('message', fromPage);
      return startPage();
    }
    try {
      await camera();
      if (closed) return;
      say('Loading body tracking. The first time takes a moment…');

      renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true, preserveDrawingBuffer: false });
      renderer.setPixelRatio(1);
      const scene = new THREE.Scene();
      const pmrem = new THREE.PMREMGenerator(renderer);
      scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
      const sun = new THREE.DirectionalLight(0xffffff, 1);
      sun.position.set(1, 2, 3);
      scene.add(sun);
      // Heads are placed in the tracker's own 3D space.
      const view = new THREE.PerspectiveCamera(product.perspective, 1, 1, 10000);

      const [gltf, made] = await Promise.all([new GLTFLoader().loadAsync(modelUrl), createTracker()]);
      tracker = made;
      if (closed) return tracker.close();
      gltf.scene.traverse((o) => o.isMesh && materials.push(o.material));
      if (gltf.animations[0]) {
        mixer = new THREE.AnimationMixer(gltf.scene);
        mixer.clipAction(gltf.animations[0]).play();
      }
      await Promise.all(options.map(applyFinish));

      const slots = product.build(gltf.scene);
      slots.forEach((s) => { s.visible = false; scene.add(s); });

      let last = -1, seen = 0;
      const tick = () => {
        if (closed) return;
        frame = requestAnimationFrame(tick);
        const { videoWidth: W, videoHeight: H } = video;
        if (!W || video.currentTime === last) return;
        last = video.currentTime;
        if (canvas.width !== W || canvas.height !== H) {
          renderer.setSize(W, H, false);
          view.aspect = W / H;
          view.updateProjectionMatrix();
        }
        const poses = product.solve(tracker.detectForVideo(video, performance.now()));
        poses.forEach((pose, i) => {
          const slot = slots[i];
          if (!pose) { slot.visible = false; return; }
          const s = pose.scale * size;
          if (!slot.visible) {
            slot.position.copy(pose.position);
            slot.quaternion.copy(pose.quaternion);
            slot.scale.setScalar(s);
          } else {
            // Ease towards the new reading to calm jitter.
            slot.position.lerp(pose.position, 0.55);
            slot.quaternion.slerp(pose.quaternion, 0.4);
            slot.scale.lerp(v3(s, s, s), 0.3);
          }
          slot.visible = true;
        });
        if (poses.some(Boolean)) seen = performance.now();
        say(performance.now() - seen < 600 ? '' : product.hint);
        if (mixer) {
          const d = new Date();
          mixer.setTime(d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + 0.001);
        }
        renderer.render(scene, view);
      };
      say(product.hint);
      tick();
    } catch (error) {
      console.warn(error);
      say(problem(error));
    }
  }

  // option: { material name, colour as linear [r,g,b,a] or a function giving a texture address }
  async function applyFinish({ mat, color, texture }) {
    if (product.frame) return toPage({ finish: { mat, url: new URL(await texture(), location.href).href } });
    const targets = materials.filter((m) => m.name === mat);
    if (color) return targets.forEach((m) => m.color.setRGB(color[0], color[1], color[2]));
    const map = await new THREE.TextureLoader().loadAsync(await texture());
    map.flipY = false;
    map.colorSpace = THREE.SRGBColorSpace;
    targets.forEach((m) => { m.map = map; m.needsUpdate = true; });
  }

  // Colour buttons
  const box = root.querySelector('.tryon-options');
  const groups = new Map();
  for (const o of options.all) {
    if (!groups.has(o.mat)) {
      const row = document.createElement('div');
      row.append(Object.assign(document.createElement('span'), { textContent: o.label }));
      groups.set(o.mat, row);
      box.append(row);
    }
    const button = Object.assign(document.createElement('button'), { type: 'button', ariaLabel: `${o.label}: ${o.title}`, title: o.title });
    button.style.background = o.swatch;
    button.setAttribute('aria-pressed', o.selected);
    o.button = button;
    button.onclick = () => {
      groups.get(o.mat).querySelectorAll('button').forEach((b) => b.setAttribute('aria-pressed', b === button));
      o.choose();
      applyFinish(o);
    };
    groups.get(o.mat).append(button);
  }

  function close() {
    if (closed) return;
    closed = true;
    cancelAnimationFrame(frame);
    removeEventListener('message', fromPage);
    stream?.getTracks().forEach((t) => t.stop());
    tracker?.close();
    renderer?.dispose();
    renderer?.forceContextLoss();
    root.remove();
    document.removeEventListener('keydown', escape);
    onClose?.();
  }
  const escape = (e) => e.key === 'Escape' && close();
  document.addEventListener('keydown', escape);
  root.addEventListener('click', async (e) => {
    const action = e.target.dataset?.do;
    if (action === 'close') close();
    if (action === 'bigger') size = Math.min(size * 1.07, 1.8);
    if (action === 'smaller') size = Math.max(size / 1.07, 0.55);
    if (action === 'bigger' || action === 'smaller') toPage({ size });
    if (action === 'flip' && product.frame) toPage({ flip: true });
    else if (action === 'flip') {
      facing = facing === 'user' ? 'environment' : 'user';
      try { await camera(); } catch (error) { say(problem(error)); }
    }
  });

  start();
  return close;
}
