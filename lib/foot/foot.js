// Puts the sneaker on the foot the camera sees. The page around this one (tryon.js)
// draws the buttons and talks to it with messages.
(function () {
  const query = new URLSearchParams(location.search);
  const tell = (message) => parent.postMessage({ from: 'tracker', ...message }, location.origin);
  const canvases = [document.getElementById('video'), document.getElementById('shoes')];
  const dpr = () => window.devicePixelRatio || 1;
  const fit = (c) => { c.width = Math.round(innerWidth * dpr()); c.height = Math.round(innerHeight * dpr()); };
  canvases.forEach(fit);

  let three, size = 1, found = false;

  function finish(url) {
    new THREE.TextureLoader().load(url, (map) => {
      map.flipY = false;
      map.encoding = THREE.sRGBEncoding;
      three.scene.traverse((o) => {
        if (o.isMesh && o.material.name === 'M_Sneaker') { o.material.map = map; o.material.needsUpdate = true; }
      });
    });
  }

  function resizeShoes(value) {
    size = value;
    three.scene.traverse((o) => { if (o.name === 'holder') o.scale.setScalar(size); });
  }

  function addModels() {
    const manager = three.loadingManager;
    const loader = new THREE.GLTFLoader(manager);
    loader.load(query.get('model'), (gltf) => {
      const shoe = gltf.scene;
      // Our model: y up, toe towards +z, in metres. The tracker: z up, toe towards +y.
      shoe.setRotationFromMatrix(new THREE.Matrix4().set(-1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0, 0, 0, 0, 0, 1));
      shoe.scale.setScalar(4.16);
      shoe.position.set(-0.075, 0.066, -0.3);
      const holder = new THREE.Group();
      holder.name = 'holder';
      holder.add(shoe);
      HandTrackerThreeHelper.add_threeObject(holder);
      if (query.get('finish')) finish(query.get('finish'));
    }, undefined, () => tell({ error: 'load' }));

    loader.load('occluder.glb', (gltf) => {
      // Hides the part of the shoe that is behind the leg.
      const occluder = gltf.scene.children[0];
      occluder.scale.multiplyScalar(0.95);
      occluder.position.add(new THREE.Vector3(0, -0.02, 0));
      HandTrackerThreeHelper.add_threeOccluder(occluder);
    });
    manager.onLoad = () => tell({ ready: true });
  }

  HandTrackerThreeHelper.init({
    poseLandmarksLabels: ['ankleBack', 'ankleOut', 'ankleIn', 'ankleFront', 'heelBackOut', 'heelBackIn',
      'pinkyToeBaseTop', 'middleToeBaseTop', 'bigToeBaseTop'],
    enableFlipObject: true,
    cameraZoom: 1,
    freeZRot: false,
    threshold: 0.85,
    scanSettings: {
      multiDetectionSearchSlotsRate: 0.5,
      multiDetectionMaxOverlap: 0.3,
      multiDetectionOverlapScaleXY: [0.5, 1],
      multiDetectionEqualizeSearchSlotScale: true,
      multiDetectionForceSearchOnOtherSide: true,
      multiDetectionForceChirality: 1,
      disableIsRightHandNNEval: true,
      overlapFactors: [1.0, 1.0, 1.0],
      translationScalingFactors: [0.3, 0.3, 1],
      nScaleLevels: 2,
      scale0Factor: 0.5,
    },
    handTrackerCanvas: canvases[0],
    VTOCanvas: canvases[1],
    NNsPaths: ['NN_FOOT_31.json'],
    maxHandsDetected: 2, // both feet
    stabilizationSettings: { NNSwitchMask: { isRightHand: false, isFlipped: false } },
    landmarksStabilizerSpec: { minCutOff: 0.001, beta: 5 },
    callbackTrack(states) {
      const now = [].concat(states).some((s) => s.isDetected);
      if (now !== found) { found = now; tell({ found }); }
    },
  }).then((started) => {
    three = started;
    three.renderer.outputEncoding = THREE.sRGBEncoding;
    const sun = new THREE.DirectionalLight(0xffffff, 1);
    sun.position.set(1, 1, 2);
    three.scene.add(new THREE.HemisphereLight(0xffffff, 0x666677, 0.9), sun);
    addModels();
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
    if (event.data.finish) finish(event.data.finish.url);
    if (event.data.size) resizeShoes(event.data.size);
  });
})();
