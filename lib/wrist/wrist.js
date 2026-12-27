// Puts the watch on the wrist the camera sees, palm side or back. The page around this one
// (tryon.js) draws the buttons and talks to it with messages.
(function () {
  const query = new URLSearchParams(location.search);
  const tell = (message) => parent.postMessage({ from: 'tracker', ...message }, location.origin);
  const canvases = [document.getElementById('video'), document.getElementById('watch')];
  const dpr = () => window.devicePixelRatio || 1;
  const fit = (c) => { c.width = Math.round(innerWidth * dpr()); c.height = Math.round(innerHeight * dpr()); };
  canvases.forEach(fit);

  // Front and laptop cameras should behave like a mirror.
  const phone = matchMedia('(pointer: coarse)').matches;
  let facing = 'environment';
  const mirror = () => document.body.classList.toggle('mirror', facing === 'user' || !phone);

  // Placement in the tracker's wrist space (about 1 unit = 1 cm):
  // x across the wrist, y out of the back of the hand, z along the arm towards the hand.
  const CENTRE = [0, -0.4, 0]; // middle of the wrist
  const SCALE = 112; // our model is in metres

  let three, found = false, size = 1, mixer, holder, side, materials = [];

  async function finish({ mat, url }) {
    const map = await new THREE.TextureLoader().loadAsync(url);
    map.flipY = false;
    map.encoding = THREE.sRGBEncoding;
    materials.filter((m) => m.name === mat).forEach((m) => { m.map = map; m.needsUpdate = true; });
  }

  // Soft studio light, so the metal has something to reflect.
  function studio() {
    const room = new THREE.Scene();
    room.add(new THREE.Mesh(new THREE.BoxGeometry(10, 10, 10), new THREE.MeshBasicMaterial({ color: 0x55585e, side: THREE.BackSide })));
    for (const [x, y, z, s] of [[0, 4.9, 0, 4], [-4.9, 1, 2, 3], [3, 1, 4.9, 2.5]]) {
      const lamp = new THREE.Mesh(new THREE.BoxGeometry(s, s, s), new THREE.MeshBasicMaterial({ color: 0xffffff }));
      lamp.position.set(x, y, z).multiplyScalar(1.15);
      room.add(lamp);
    }
    return new THREE.PMREMGenerator(three.renderer).fromScene(room, 0.04).texture;
  }

  function addModel() {
    new THREE.GLTFLoader().load(query.get('model'), (gltf) => {
      const watch = gltf.scene;
      watch.traverse((o) => o.isMesh && materials.push(o.material));
      if (gltf.animations[0]) {
        mixer = new THREE.AnimationMixer(watch);
        mixer.clipAction(gltf.animations[0]).play();
      }
      watch.position.set(0, -0.032, 0); // origin in the middle of the strap loop
      const straight = new THREE.Group();
      straight.rotation.z = -27 * THREE.MathUtils.DEG2RAD; // the model's strap is 27 degrees off upright
      straight.add(watch);
      // Our model: dial towards +z, crown towards +x (along the arm), strap running along y.
      const turned = new THREE.Group();
      turned.setRotationFromMatrix(new THREE.Matrix4().set(0, 1, 0, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, 0, 0, 1));
      turned.scale.setScalar(SCALE);
      turned.add(straight);
      side = new THREE.Group(); // half a turn about the arm moves the dial to the palm side
      side.add(turned);
      holder = new THREE.Group();
      holder.position.fromArray(CENTRE);
      holder.scale.setScalar(size);
      holder.add(side);
      HandTrackerThreeHelper.add_threeObject(holder);

      // Hides the part of the strap that is behind the arm.
      const arm = new THREE.CylinderGeometry(1, 1, 12, 40, 1, false);
      arm.rotateX(Math.PI / 2);
      arm.scale(3.25, 2.3, 1);
      const occluder = new THREE.Mesh(arm);
      occluder.position.fromArray(CENTRE);
      HandTrackerThreeHelper.add_threeOccluder(occluder);
      tell({ ready: true });
    }, undefined, () => tell({ error: 'load' }));
  }

  // The dial goes on whichever side of the wrist the camera sees.
  const out = new THREE.Vector3(), at = new THREE.Vector3();
  function chooseSide() {
    holder.updateWorldMatrix(true, false);
    out.setFromMatrixColumn(holder.matrixWorld, 1).normalize();
    at.setFromMatrixPosition(holder.matrixWorld).normalize();
    const facingUs = -out.dot(at);
    if (facingUs < -0.2) side.rotation.z = Math.PI; // the gap stops it flickering edge-on
    else if (facingUs > 0.2) side.rotation.z = 0;
  }

  function frame(state) {
    if (state.isDetected !== found) { found = state.isDetected; tell({ found }); }
    if (found && holder) chooseSide();
    if (mixer) {
      const d = new Date();
      mixer.setTime(d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds() + 0.001);
    }
  }

  HandTrackerThreeHelper.init({
    poseLandmarksLabels: ['wristBack', 'wristLeft', 'wristRight', 'wristPalm', 'wristPalmTop', 'wristBackTop',
      'wristRightBottom', 'wristLeftBottom'],
    objectPointsPositionFactors: [1.0, 1.3, 1.0],
    poseFilter: PoseFlipFilter.instance({}),
    enableFlipObject: false, // never mirror the dial
    threshold: 0.95,
    scanSettings: { translationScalingFactors: [0.3, 0.3, 1] },
    videoSettings: { facingMode: facing },
    handTrackerCanvas: canvases[0],
    VTOCanvas: canvases[1],
    NNsPaths: ['NN_WRIST_27.json'],
    landmarksStabilizerSpec: { minCutOff: 0.001, beta: 5 },
    callbackTrack: frame,
  }).then((started) => {
    three = started;
    three.renderer.outputEncoding = THREE.sRGBEncoding;
    three.scene.environment = studio();
    const sun = new THREE.DirectionalLight(0xffffff, 0.8);
    sun.position.set(1, 2, 3);
    three.scene.add(sun);
    mirror();
    addModel();
    addEventListener('resize', () => {
      const w = Math.round(innerWidth * dpr()), h = Math.round(innerHeight * dpr());
      HandTrackerThreeHelper.resize(w, h);
      three.renderer.setViewport(0, 0, w, h);
    });
  }).catch((error) => {
    console.warn(error);
    tell({ error: 'camera' });
  });

  addEventListener('message', (event) => {
    if (event.origin !== location.origin || !three) return;
    if (event.data.finish) finish(event.data.finish);
    if (event.data.size) { size = event.data.size; holder?.scale.setScalar(size); }
    if (event.data.flip) {
      const next = facing === 'user' ? 'environment' : 'user';
      WEBARROCKSHAND.update_videoSettings({ facingMode: next }).then(() => { facing = next; mirror(); }).catch(console.warn);
    }
  });
})();
