import * as THREE from 'three';
import { LOADOUTS, getWeapon, CATEGORY_LABELS, type WeaponDef } from './weapons';

export interface GameState {
  health: number;
  maxHealth: number;
  ammo: number;
  reserveAmmo: number;
  magazineSize: number;
  score: number;
  kills: number;
  headshots: number;
  currentWeapon: WeaponDef;
  isReloading: boolean;
  isZoomed: boolean;
  killFeed: KillFeedEntry[];
  wave: number;
  enemiesAlive: number;
  weaponCategory: string;
}

export interface KillFeedEntry {
  weapon: string;
  target: string;
  headshot: boolean;
  time: number;
}

type GameCallback = (state: GameState) => void;

const ENEMY_NAMES = ['Hostile', 'Target', 'Tango', 'Bandit', 'Raider', 'Merc'];

export class Game {
  private canvasRef!: HTMLCanvasElement;
  private renderer!: THREE.WebGLRenderer;
  private scene!: THREE.Scene;
  private camera!: THREE.PerspectiveCamera;
  private clock = new THREE.Clock();

  // Player
  private yaw = 0;
  private pitch = 0;
  private velocity = new THREE.Vector3();
  private direction = new THREE.Vector3();
  private moveState = { forward: false, backward: false, left: false, right: false };
  private isPointerLocked = false;
  private baseFov = 80;

  // Weapon
  private currentWeaponIdx = 1;
  private ammoInMag: number[] = [];
  private reserveAmmo: number[] = [];
  private lastShotTime = 0;
  private isReloading = false;
  private isZoomed = false;
  private recoilOffset = new THREE.Vector2();
  private recoilRecovery = new THREE.Vector2();

  // Shooting
  private raycaster = new THREE.Raycaster();
  private muzzleLight!: THREE.PointLight;
  private muzzleMesh!: THREE.Mesh;
  private trailLine!: THREE.Line;
  private trailMaterial!: THREE.LineBasicMaterial;
  private tracerActive = false;

  // Enemies
  private enemies: {
    group: THREE.Group;
    health: number;
    maxHealth: number;
    speed: number;
    lastAttack: number;
    attackCooldown: number;
    name: string;
    isHeadshot: boolean;
    damage: number;
  }[] = [];
  private enemySpawnTimer = 0;
  private wave = 1;
  private enemiesPerWave = 5;
  private enemiesSpawnedThisWave = 0;
  private waveDelay = 0;

  // FX
  private particles: {
    mesh: THREE.Mesh;
    velocity: THREE.Vector3;
    life: number;
    maxLife: number;
  }[] = [];

  // Sound
  private audioCtx: AudioContext | null = null;

  // State
  private health = 100;
  private maxHealth = 100;
  private score = 0;
  private kills = 0;
  private headshots = 0;
  private killFeed: KillFeedEntry[] = [];
  private cb: GameCallback | null = null;
  private animFrame = 0;

  // Environment
  private obstacles: THREE.Mesh[] = [];
  private ground!: THREE.Mesh;

  // Mouse
  private mouseDown = false;

  constructor(canvas: HTMLCanvasElement) {
    this.canvasRef = canvas;
    this.initAudio();
  }

  private initAudio() {
    try {
      this.audioCtx = new AudioContext();
    } catch {
      // Audio not supported
    }
  }

  private playShootSound(weapon: WeaponDef) {
    if (!this.audioCtx) return;
    const ctx = this.audioCtx;
    const t = ctx.currentTime;

    // Noise burst for gunshot
    const bufferSize = ctx.sampleRate * 0.15;
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < bufferSize; i++) {
      data[i] = (Math.random() * 2 - 1) * Math.exp(-i / (bufferSize * 0.05));
    }
    const noise = ctx.createBufferSource();
    noise.buffer = buffer;

    const gain = ctx.createGain();
    gain.gain.setValueAtTime(0.4 * weapon.soundPitch, t);
    gain.gain.exponentialRampToValueAtTime(0.01, t + 0.15);

    // Low pass filter
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(3000 * weapon.soundPitch, t);
    filter.frequency.exponentialRampToValueAtTime(200, t + 0.15);

    noise.connect(filter);
    filter.connect(gain);
    gain.connect(ctx.destination);
    noise.start(t);
    noise.stop(t + 0.2);
  }

  private playReloadSound() {
    if (!this.audioCtx) return;
    const ctx = this.audioCtx;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(800, t);
    osc.frequency.linearRampToValueAtTime(400, t + 0.3);
    gain.gain.setValueAtTime(0.1, t);
    gain.gain.linearRampToValueAtTime(0, t + 0.3);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.3);
  }

  private playHitSound() {
    if (!this.audioCtx) return;
    const ctx = this.audioCtx;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(200, t);
    osc.frequency.exponentialRampToValueAtTime(50, t + 0.1);
    gain.gain.setValueAtTime(0.15, t);
    gain.gain.exponentialRampToValueAtTime(0.01, t + 0.1);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.12);
  }

  private playHeadshotSound() {
    if (!this.audioCtx) return;
    const ctx = this.audioCtx;
    const t = ctx.currentTime;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'square';
    osc.frequency.setValueAtTime(600, t);
    osc.frequency.exponentialRampToValueAtTime(1200, t + 0.15);
    gain.gain.setValueAtTime(0.2, t);
    gain.gain.exponentialRampToValueAtTime(0.01, t + 0.2);
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(t);
    osc.stop(t + 0.2);
  }

  async init() {
    const w = this.canvasRef.clientWidth;
    const h = this.canvasRef.clientHeight;

    // Renderer
    this.renderer = new THREE.WebGLRenderer({
      canvas: this.canvasRef,
      antialias: true,
      alpha: false,
    });
    this.renderer.setSize(w, h);
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.setClearColor(0x87CEEB);

    // Scene
    this.scene = new THREE.Scene();
    this.scene.fog = new THREE.Fog(0x87CEEB, 20, 120);

    // Camera
    this.camera = new THREE.PerspectiveCamera(this.baseFov, w / h, 0.1, 500);
    this.camera.position.set(0, 1.7, 0);

    // Lighting
    const ambient = new THREE.AmbientLight(0x404060, 0.6);
    this.scene.add(ambient);

    const sun = new THREE.DirectionalLight(0xffffff, 1.0);
    sun.position.set(50, 80, 30);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 1;
    sun.shadow.camera.far = 200;
    sun.shadow.camera.left = -60;
    sun.shadow.camera.right = 60;
    sun.shadow.camera.top = 60;
    sun.shadow.camera.bottom = -60;
    this.scene.add(sun);

    // Hemisphere light
    const hemi = new THREE.HemisphereLight(0x87CEEB, 0x4a3c2a, 0.5);
    this.scene.add(hemi);

    // Ground
    this.buildEnvironment();

    // Muzzle flash
    const muzzleGeo = new THREE.SphereGeometry(0.05, 8, 8);
    const muzzleMat = new THREE.MeshBasicMaterial({
      color: 0xffff00,
      transparent: true,
      opacity: 0,
    });
    this.muzzleMesh = new THREE.Mesh(muzzleGeo, muzzleMat);
    this.muzzleMesh.position.set(0.3, -0.25, -0.6);
    this.camera.add(this.muzzleMesh);

    this.muzzleLight = new THREE.PointLight(0xffaa00, 0, 5);
    this.muzzleLight.position.set(0.3, -0.25, -0.6);
    this.camera.add(this.muzzleLight);

    // Tracer
    this.trailMaterial = new THREE.LineBasicMaterial({
      color: 0xffff88,
      transparent: true,
      opacity: 0,
      linewidth: 2,
    });
    const trailGeo = new THREE.BufferGeometry();
    trailGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(6), 3));
    this.trailLine = new THREE.Line(trailGeo, this.trailMaterial);
    this.scene.add(this.trailLine);

    this.scene.add(this.camera);

    // Initialize ammo
    for (let i = 0; i < 13; i++) {
      this.ammoInMag.push(0);
      this.reserveAmmo.push(0);
    }
    this.loadWeaponAmmo(this.currentWeaponIdx);

    // Events
    this.setupEvents();

    // Start loop
    this.animate();
  }

  private buildEnvironment() {
    // Ground with texture pattern
    const groundGeo = new THREE.PlaneGeometry(200, 200);
    const groundMat = new THREE.MeshStandardMaterial({ color: 0x6b7a3a, roughness: 0.9 });
    this.ground = new THREE.Mesh(groundGeo, groundMat);
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.scene.add(this.ground);

    // Grid lines on ground (subtle)
    const gridHelper = new THREE.GridHelper(200, 100, 0x445522, 0x445522);
    gridHelper.position.y = 0.01;
    (gridHelper.material as THREE.Material).transparent = true;
    (gridHelper.material as THREE.Material).opacity = 0.2;
    this.scene.add(gridHelper);

    // Walls / Barriers
    const barrierMat = new THREE.MeshStandardMaterial({ color: 0x7a7560, roughness: 0.8 });
    const barrierPositions = [
      // Center walls
      { x: -10, z: -20, w: 4, h: 2.5, d: 0.5 },
      { x: 10, z: -20, w: 4, h: 2.5, d: 0.5 },
      { x: 0, z: -30, w: 0.5, h: 2.5, d: 8 },
      // Left side
      { x: -25, z: -10, w: 8, h: 2, d: 0.5 },
      { x: -25, z: -25, w: 0.5, h: 2, d: 8 },
      // Right side
      { x: 25, z: -10, w: 8, h: 2, d: 0.5 },
      { x: 25, z: -25, w: 0.5, h: 2, d: 8 },
      // Forward
      { x: -15, z: -45, w: 0.5, h: 2.5, d: 10 },
      { x: 15, z: -45, w: 0.5, h: 2.5, d: 10 },
      { x: 0, z: -50, w: 12, h: 2.5, d: 0.5 },
      // Corner cover
      { x: -30, z: 0, w: 6, h: 1.5, d: 0.5 },
      { x: 30, z: 0, w: 6, h: 1.5, d: 0.5 },
      // Mid field
      { x: -8, z: -35, w: 3, h: 1.8, d: 0.5 },
      { x: 8, z: -35, w: 3, h: 1.8, d: 0.5 },
      { x: 0, z: -15, w: 0.5, h: 1.8, d: 4 },
    ];

    for (const bp of barrierPositions) {
      const geo = new THREE.BoxGeometry(bp.w, bp.h, bp.d);
      const mesh = new THREE.Mesh(geo, barrierMat);
      mesh.position.set(bp.x, bp.h / 2, bp.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      this.obstacles.push(mesh);
    }

    // Crates / boxes
    const crateMat = new THREE.MeshStandardMaterial({ color: 0x8B6914, roughness: 0.85 });
    const cratePositions = [
      { x: -5, z: -12 }, { x: 5, z: -12 },
      { x: -18, z: -18 }, { x: 18, z: -18 },
      { x: -12, z: -28 }, { x: 12, z: -28 },
      { x: -20, z: -5 }, { x: 20, z: -5 },
      { x: -3, z: -40 }, { x: 3, z: -40 },
    ];

    for (const cp of cratePositions) {
      const size = 1 + Math.random() * 0.8;
      const geo = new THREE.BoxGeometry(size, size, size);
      const mesh = new THREE.Mesh(geo, crateMat);
      mesh.position.set(cp.x, size / 2, cp.z);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      this.scene.add(mesh);
      this.obstacles.push(mesh);
    }

    // Distant buildings (low detail)
    const buildingMat = new THREE.MeshStandardMaterial({ color: 0x555566, roughness: 0.7 });
    for (let i = 0; i < 30; i++) {
      const angle = (i / 30) * Math.PI * 2;
      const dist = 70 + Math.random() * 30;
      const bx = Math.cos(angle) * dist;
      const bz = Math.sin(angle) * dist - 20;
      const bw = 5 + Math.random() * 10;
      const bh = 5 + Math.random() * 20;
      const bd = 5 + Math.random() * 10;

      const geo = new THREE.BoxGeometry(bw, bh, bd);
      const mesh = new THREE.Mesh(geo, buildingMat);
      mesh.position.set(bx, bh / 2, bz);
      this.scene.add(mesh);
    }

    // Sky dome
    const skyGeo = new THREE.SphereGeometry(250, 16, 16);
    const skyMat = new THREE.MeshBasicMaterial({
      color: 0x87CEEB,
      side: THREE.BackSide,
      fog: false,
    });
    const sky = new THREE.Mesh(skyGeo, skyMat);
    this.scene.add(sky);
  }

  private setupEvents() {
    // Pointer lock
    this.canvasRef.addEventListener('click', () => {
      if (!this.isPointerLocked) {
        this.canvasRef.requestPointerLock();
      }
    });

    document.addEventListener('pointerlockchange', () => {
      this.isPointerLocked = document.pointerLockElement === this.canvasRef;
    });

    // Mouse move
    document.addEventListener('mousemove', (e) => {
      if (!this.isPointerLocked) return;
      const sensitivity = 0.002;
      this.yaw -= e.movementX * sensitivity;
      this.pitch -= e.movementY * sensitivity;
      this.pitch = Math.max(-Math.PI / 2.2, Math.min(Math.PI / 2.2, this.pitch));
    });

    // Mouse buttons
    document.addEventListener('mousedown', (e) => {
      if (e.button === 0) this.mouseDown = true;
    });
    document.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseDown = false;
    });

    // Keyboard
    document.addEventListener('keydown', (e) => {
      if (!this.isPointerLocked) return;
      const key = e.key.toLowerCase();
      if (key === 'w' || key === 'arrowup') this.moveState.forward = true;
      if (key === 's' || key === 'arrowdown') this.moveState.backward = true;
      if (key === 'a' || key === 'arrowleft') this.moveState.left = true;
      if (key === 'd' || key === 'arrowright') this.moveState.right = true;
      if (key === 'r') this.reload();
      if (key === '1') this.switchWeapon(1);
      if (key === '2') this.switchWeapon(2);
      if (key === '3') this.switchWeapon(3);
      if (key === '4') this.switchWeapon(4);
      if (key === '5') this.switchWeapon(5);
    });

    document.addEventListener('keyup', (e) => {
      const key = e.key.toLowerCase();
      if (key === 'w' || key === 'arrowup') this.moveState.forward = false;
      if (key === 's' || key === 'arrowdown') this.moveState.backward = false;
      if (key === 'a' || key === 'arrowleft') this.moveState.left = false;
      if (key === 'd' || key === 'arrowright') this.moveState.right = false;
    });

    // Mouse wheel for zoom
    document.addEventListener('mousedown', (e) => {
      if (!this.isPointerLocked) return;
      if (e.button === 2) { // Right click
        this.isZoomed = true;
      }
    });
    document.addEventListener('mouseup', (e) => {
      if (e.button === 2) {
        this.isZoomed = false;
      }
    });

    // Prevent context menu
    document.addEventListener('contextmenu', (e) => e.preventDefault());

    // Resize
    window.addEventListener('resize', () => {
      const w = this.canvasRef.clientWidth;
      const h = this.canvasRef.clientHeight;
      this.camera.aspect = w / h;
      this.camera.updateProjectionMatrix();
      this.renderer.setSize(w, h);
    });
  }

  private loadWeaponAmmo(slot: number) {
    const weaponId = LOADOUTS[slot];
    if (!weaponId) return;
    const weapon = getWeapon(weaponId)!;
    if (this.ammoInMag[slot] === 0 && this.reserveAmmo[slot] === 0) {
      this.ammoInMag[slot] = weapon.magazineSize;
      this.reserveAmmo[slot] = weapon.reserveAmmo;
    }
  }

  private getCurrentWeapon(): WeaponDef {
    return getWeapon(LOADOUTS[this.currentWeaponIdx])!;
  }

  private switchWeapon(slot: number) {
    if (slot < 1 || slot > 5) return;
    if (slot === this.currentWeaponIdx) return;
    if (this.isReloading) return;

    this.currentWeaponIdx = slot;
    this.loadWeaponAmmo(slot);
    this.recoilOffset.set(0, 0);
    this.recoilRecovery.set(0, 0);
    this.emitState();
  }

  private reload() {
    const weapon = this.getCurrentWeapon();
    const slot = this.currentWeaponIdx;

    if (this.isReloading) return;
    if (this.ammoInMag[slot] >= weapon.magazineSize) return;
    if (this.reserveAmmo[slot] <= 0) return;

    this.isReloading = true;
    this.playReloadSound();

    setTimeout(() => {
      const needed = weapon.magazineSize - this.ammoInMag[slot];
      const available = this.reserveAmmo[slot];
      const toLoad = Math.min(needed, available);

      this.ammoInMag[slot] += toLoad;
      this.reserveAmmo[slot] -= toLoad;
      this.isReloading = false;
      this.emitState();
    }, weapon.reloadTime);

    this.emitState();
  }

  private shoot() {
    const weapon = this.getCurrentWeapon();
    const slot = this.currentWeaponIdx;
    const now = performance.now();

    if (this.isReloading) return;
    if (this.ammoInMag[slot] <= 0) {
      this.reload();
      return;
    }
    if (now - this.lastShotTime < weapon.fireRate) return;

    this.lastShotTime = now;
    this.ammoInMag[slot]--;

    // Recoil
    const zoomMult = this.isZoomed ? 0.4 : 1.0;
    this.recoilOffset.x += (Math.random() - 0.5) * weapon.recoilHorizontal * zoomMult;
    this.recoilOffset.y += weapon.recoilVertical * zoomMult;

    // Muzzle flash
    this.showMuzzleFlash(weapon);

    // Sound
    this.playShootSound(weapon);

    // Raycast
    const camera = this.camera;
    const spread = this.isZoomed ? weapon.zoomSpread : weapon.spread;

    const spreadX = (Math.random() - 0.5) * spread;
    const spreadY = (Math.random() - 0.5) * spread;

    const direction = new THREE.Vector3(spreadX, spreadY, -1);
    direction.applyQuaternion(camera.quaternion);

    this.raycaster.set(camera.position, direction.normalize());

    // Check enemy hits
    const enemyGroups = this.enemies.map(e => e.group);
    const intersects = this.raycaster.intersectObjects(enemyGroups, true);

    const origin = camera.position.clone();
    let hitPoint = origin.clone().add(direction.clone().multiplyScalar(100));

    if (intersects.length > 0) {
      hitPoint = intersects[0].point;
      const hitMesh = intersects[0].object;

      // Find which enemy
      const enemyIdx = this.enemies.findIndex(e => {
        let parent: THREE.Object3D | null = hitMesh;
        while (parent) {
          if (parent === e.group) return true;
          parent = parent.parent;
        }
        return false;
      });

      if (enemyIdx !== -1) {
        const enemy = this.enemies[enemyIdx];
        const hitY = intersects[0].point.y;
        const isHeadshot = hitY > enemy.group.position.y + 1.5;

        let damage = weapon.damage;
        if (isHeadshot) damage *= weapon.headshotMultiplier;

        enemy.health -= damage;

        // Blood particles
        this.spawnBloodParticles(intersects[0].point, 8);

        if (isHeadshot) {
          this.playHeadshotSound();
        } else {
          this.playHitSound();
        }

        if (enemy.health <= 0) {
          this.score += isHeadshot ? 150 : 100;
          this.kills++;
          if (isHeadshot) this.headshots++;

          this.killFeed.push({
            weapon: weapon.name,
            target: enemy.name,
            headshot: isHeadshot,
            time: performance.now(),
          });
          if (this.killFeed.length > 5) this.killFeed.shift();

          // Remove enemy
          this.scene.remove(enemy.group);
          this.enemies.splice(enemyIdx, 1);
        }
      }
    } else {
      // Check obstacle hit
      const obsIntersects = this.raycaster.intersectObjects(this.obstacles);
      if (obsIntersects.length > 0) {
        hitPoint = obsIntersects[0].point;
        this.spawnSparks(hitPoint, 4);
      }
    }

    // Tracer
    this.showTracer(origin, hitPoint);

    this.emitState();
  }

  private showMuzzleFlash(weapon: WeaponDef) {
    (this.muzzleMesh.material as THREE.MeshBasicMaterial).opacity = 1;
    this.muzzleLight.intensity = 3 * weapon.muzzleScale;
    this.muzzleMesh.scale.setScalar(weapon.muzzleScale);

    setTimeout(() => {
      (this.muzzleMesh.material as THREE.MeshBasicMaterial).opacity = 0;
      this.muzzleLight.intensity = 0;
    }, 40);
  }

  private showTracer(from: THREE.Vector3, to: THREE.Vector3) {
    const positions = this.trailLine.geometry.attributes.position.array as Float32Array;
    positions[0] = from.x;
    positions[1] = from.y;
    positions[2] = from.z;
    positions[3] = to.x;
    positions[4] = to.y;
    positions[5] = to.z;
    this.trailLine.geometry.attributes.position.needsUpdate = true;
    this.trailMaterial.opacity = 0.8;
    this.tracerActive = true;
  }

  private spawnBloodParticles(pos: THREE.Vector3, count: number) {
    for (let i = 0; i < count; i++) {
      const geo = new THREE.BoxGeometry(0.06, 0.06, 0.06);
      const mat = new THREE.MeshBasicMaterial({ color: 0xcc0000 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(pos);
      mesh.position.add(new THREE.Vector3(
        (Math.random() - 0.5) * 0.3,
        (Math.random() - 0.5) * 0.3,
        (Math.random() - 0.5) * 0.3
      ));
      this.scene.add(mesh);
      this.particles.push({
        mesh,
        velocity: new THREE.Vector3(
          (Math.random() - 0.5) * 3,
          Math.random() * 3,
          (Math.random() - 0.5) * 3
        ),
        life: 1.0,
        maxLife: 1.0,
      });
    }
  }

  private spawnSparks(pos: THREE.Vector3, count: number) {
    for (let i = 0; i < count; i++) {
      const geo = new THREE.BoxGeometry(0.04, 0.04, 0.04);
      const mat = new THREE.MeshBasicMaterial({ color: 0xffaa00 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.copy(pos);
      this.scene.add(mesh);
      this.particles.push({
        mesh,
        velocity: new THREE.Vector3(
          (Math.random() - 0.5) * 5,
          Math.random() * 5,
          (Math.random() - 0.5) * 5
        ),
        life: 0.5,
        maxLife: 0.5,
      });
    }
  }

  private spawnEnemy() {
    const angle = Math.random() * Math.PI * 2;
    const dist = 20 + Math.random() * 30;
    const x = Math.cos(angle) * dist;
    const z = Math.sin(angle) * dist - 10;

    // Create enemy mesh (humanoid shape)
    const group = new THREE.Group();

    // Body
    const bodyGeo = new THREE.BoxGeometry(0.5, 0.7, 0.3);
    const bodyMat = new THREE.MeshStandardMaterial({ color: 0x2a2a3a });
    const body = new THREE.Mesh(bodyGeo, bodyMat);
    body.position.y = 1.1;
    body.castShadow = true;
    group.add(body);

    // Head
    const headGeo = new THREE.BoxGeometry(0.3, 0.3, 0.3);
    const headMat = new THREE.MeshStandardMaterial({ color: 0x333345 });
    const head = new THREE.Mesh(headGeo, headMat);
    head.position.y = 1.7;
    head.castShadow = true;
    group.add(head);

    // Arms
    const armGeo = new THREE.BoxGeometry(0.15, 0.6, 0.15);
    const armMat = new THREE.MeshStandardMaterial({ color: 0x252535 });
    const leftArm = new THREE.Mesh(armGeo, armMat);
    leftArm.position.set(-0.35, 1.1, 0);
    leftArm.castShadow = true;
    group.add(leftArm);
    const rightArm = new THREE.Mesh(armGeo, armMat);
    rightArm.position.set(0.35, 1.1, 0);
    rightArm.castShadow = true;
    group.add(rightArm);

    // Legs
    const legGeo = new THREE.BoxGeometry(0.18, 0.7, 0.18);
    const legMat = new THREE.MeshStandardMaterial({ color: 0x202030 });
    const leftLeg = new THREE.Mesh(legGeo, legMat);
    leftLeg.position.set(-0.12, 0.35, 0);
    leftLeg.castShadow = true;
    group.add(leftLeg);
    const rightLeg = new THREE.Mesh(legGeo, legMat);
    rightLeg.position.set(0.12, 0.35, 0);
    rightLeg.castShadow = true;
    group.add(rightLeg);

    group.position.set(x, 0, z);
    this.scene.add(group);

    const name = ENEMY_NAMES[Math.floor(Math.random() * ENEMY_NAMES.length)];

    this.enemies.push({
      group: group,
      health: 80 + this.wave * 15,
      maxHealth: 80 + this.wave * 15,
      speed: 1.5 + this.wave * 0.15,
      lastAttack: 0,
      attackCooldown: 2000 - Math.min(this.wave * 100, 1000),
      name: `${name} ${Math.floor(Math.random() * 99)}`,
      isHeadshot: false,
      damage: 8 + this.wave * 2,
    });
  }

  private updateEnemies(dt: number) {
    const playerPos = this.camera.position;
    const now = performance.now();

    for (let i = this.enemies.length - 1; i >= 0; i--) {
      const enemy = this.enemies[i];
      const dist = enemy.group.position.distanceTo(playerPos);

      if (dist > 1.5) {
        // Move toward player
        const dir = new THREE.Vector3()
          .subVectors(playerPos, enemy.group.position)
          .normalize();
        dir.y = 0;

        const newPos = enemy.group.position.clone()
          .add(dir.multiplyScalar(enemy.speed * dt));

        // Simple collision with obstacles
        let collides = false;
        for (const obs of this.obstacles) {
          const obsBox = new THREE.Box3().setFromObject(obs);
          const enemyBox = new THREE.Box3().setFromObject(enemy.group);
          enemyBox.min.y = 0;
          enemyBox.max.y = 2;
          if (obsBox.intersectsBox(enemyBox)) {
            collides = true;
            break;
          }
        }

        if (!collides) {
          enemy.group.position.copy(newPos);
        }

        // Face player
        enemy.group.lookAt(playerPos.x, enemy.group.position.y, playerPos.z);

        // Bobbing animation
        enemy.group.children[0].position.y = 1.1 + Math.sin(now * 0.005 + i) * 0.03;
        enemy.group.children[1].position.y = 1.7 + Math.sin(now * 0.005 + i) * 0.03;
      } else {
        // Attack player
        if (now - enemy.lastAttack > enemy.attackCooldown) {
          this.health -= enemy.damage;
          enemy.lastAttack = now;
          this.emitState();

          // Screen shake
          this.camera.position.x += (Math.random() - 0.5) * 0.2;
          this.camera.position.y += (Math.random() - 0.5) * 0.2;

          if (this.health <= 0) {
            this.health = 0;
            // Game over - respawn
            setTimeout(() => this.respawn(), 2000);
          }
        }
      }
    }
  }

  private respawn() {
    this.health = this.maxHealth;
    this.camera.position.set(0, 1.7, 0);
    this.velocity.set(0, 0, 0);
    // Remove all enemies
    for (const enemy of this.enemies) {
      this.scene.remove(enemy.group);
    }
    this.enemies = [];
    this.wave = Math.max(1, this.wave - 1);
    this.enemiesSpawnedThisWave = 0;
    this.waveDelay = 0;
    this.emitState();
  }

  private updateSpawning(dt: number) {
    // Wave management
    if (this.enemies.length === 0 && this.enemiesSpawnedThisWave >= this.enemiesPerWave) {
      this.waveDelay += dt;
      if (this.waveDelay > 3) {
        this.wave++;
        this.enemiesSpawnedThisWave = 0;
        this.enemiesPerWave = Math.min(5 + this.wave * 2, 30);
        this.waveDelay = 0;
      }
    }

    // Spawn enemies
    this.enemySpawnTimer += dt;
    const spawnInterval = Math.max(0.8, 3 - this.wave * 0.15);

    if (this.enemySpawnTimer >= spawnInterval &&
        this.enemiesSpawnedThisWave < this.enemiesPerWave &&
        this.enemies.length < 15) {
      this.spawnEnemy();
      this.enemiesSpawnedThisWave++;
      this.enemySpawnTimer = 0;
    }
  }

  private updateMovement(dt: number) {
    const speed = 5;
    const friction = 10;

    // Direction
    this.direction.set(0, 0, 0);
    if (this.moveState.forward) this.direction.z -= 1;
    if (this.moveState.backward) this.direction.z += 1;
    if (this.moveState.left) this.direction.x -= 1;
    if (this.moveState.right) this.direction.x += 1;

    if (this.direction.length() > 0) {
      this.direction.normalize();
      this.direction.applyAxisAngle(new THREE.Vector3(0, 1, 0), this.yaw);
    }

    // Accelerate
    this.velocity.x += this.direction.x * speed * dt;
    this.velocity.z += this.direction.z * speed * dt;

    // Friction
    this.velocity.x -= this.velocity.x * friction * dt;
    this.velocity.z -= this.velocity.z * friction * dt;

    // New position
    const newPos = this.camera.position.clone();
    newPos.x += this.velocity.x * dt;
    newPos.z += this.velocity.z * dt;

    // Collision with obstacles
    const playerRadius = 0.4;
    let canMoveX = true;
    let canMoveZ = true;

    for (const obs of this.obstacles) {
      const obsBox = new THREE.Box3().setFromObject(obs);
      const playerBoxX = new THREE.Box3(
        new THREE.Vector3(newPos.x - playerRadius, 0, this.camera.position.z - playerRadius),
        new THREE.Vector3(newPos.x + playerRadius, 2, this.camera.position.z + playerRadius)
      );
      const playerBoxZ = new THREE.Box3(
        new THREE.Vector3(this.camera.position.x - playerRadius, 0, newPos.z - playerRadius),
        new THREE.Vector3(this.camera.position.x + playerRadius, 2, newPos.z + playerRadius)
      );

      if (obsBox.intersectsBox(playerBoxX)) canMoveX = false;
      if (obsBox.intersectsBox(playerBoxZ)) canMoveZ = false;
    }

    // Boundary
    const boundary = 98;
    if (newPos.x < -boundary || newPos.x > boundary) canMoveX = false;
    if (newPos.z < -boundary || newPos.z > boundary) canMoveZ = false;

    if (canMoveX) this.camera.position.x = newPos.x;
    if (canMoveZ) this.camera.position.z = newPos.z;

    // Camera rotation
    const euler = new THREE.Euler(0, 0, 0, 'YXZ');
    euler.x = this.pitch + this.recoilOffset.y;
    euler.y = this.yaw + this.recoilOffset.x;
    this.camera.quaternion.setFromEuler(euler);

    // Recoil recovery
    const recoverySpeed = 3;
    this.recoilOffset.x -= this.recoilOffset.x * recoverySpeed * dt;
    this.recoilOffset.y -= this.recoilOffset.y * recoverySpeed * dt;
  }

  private updateParticles(dt: number) {
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life -= dt;
      p.velocity.y -= 9.8 * dt; // gravity
      p.mesh.position.add(p.velocity.clone().multiplyScalar(dt));
      p.mesh.rotation.x += dt * 5;
      p.mesh.rotation.z += dt * 3;

      const mat = p.mesh.material as THREE.MeshBasicMaterial;
      mat.opacity = Math.max(0, p.life / p.maxLife);
      mat.transparent = true;

      if (p.life <= 0) {
        this.scene.remove(p.mesh);
        p.mesh.geometry.dispose();
        mat.dispose();
        this.particles.splice(i, 1);
      }
    }
  }

  private updateTracer(dt: number) {
    if (this.tracerActive) {
      this.trailMaterial.opacity -= dt * 8;
      if (this.trailMaterial.opacity <= 0) {
        this.trailMaterial.opacity = 0;
        this.tracerActive = false;
      }
    }
  }

  private updateZoom(dt: number) {
    const weapon = this.getCurrentWeapon();
    const targetFov = this.isZoomed ? weapon.zoomFov : this.baseFov;
    const currentFov = this.camera.fov;
    this.camera.fov += (targetFov - currentFov) * dt * 8;
    this.camera.updateProjectionMatrix();
  }

  private animate = () => {
    this.animFrame = requestAnimationFrame(this.animate);
    const dt = Math.min(this.clock.getDelta(), 0.05);

    // Shooting
    const weapon = this.getCurrentWeapon();
    if (this.mouseDown && weapon.automatic) {
      this.shoot();
    }

    this.updateMovement(dt);
    this.updateEnemies(dt);
    this.updateSpawning(dt);
    this.updateParticles(dt);
    this.updateTracer(dt);
    this.updateZoom(dt);

    // Clean old kill feed entries
    const now = performance.now();
    this.killFeed = this.killFeed.filter(k => now - k.time < 4000);

    this.renderer.render(this.scene, this.camera);
    this.emitState();
  };

  private emitState() {
    if (!this.cb) return;
    const weapon = this.getCurrentWeapon();
    const slot = this.currentWeaponIdx;

    this.cb({
      health: Math.max(0, this.health),
      maxHealth: this.maxHealth,
      ammo: this.ammoInMag[slot] || 0,
      reserveAmmo: this.reserveAmmo[slot] || 0,
      magazineSize: weapon.magazineSize,
      score: this.score,
      kills: this.kills,
      headshots: this.headshots,
      currentWeapon: weapon,
      isReloading: this.isReloading,
      isZoomed: this.isZoomed,
      killFeed: [...this.killFeed],
      wave: this.wave,
      enemiesAlive: this.enemies.length,
      weaponCategory: CATEGORY_LABELS[weapon.category],
    });
  }

  onStateChange(cb: GameCallback) {
    this.cb = cb;
  }

  onClick() {
    if (this.isPointerLocked) {
      const weapon = this.getCurrentWeapon();
      if (!weapon.automatic) {
        this.shoot();
      }
    }
  }

  getWeaponForSlot(slot: number): WeaponDef | undefined {
    const id = LOADOUTS[slot];
    return id ? getWeapon(id) : undefined;
  }

  destroy() {
    cancelAnimationFrame(this.animFrame);
    document.exitPointerLock();
    this.renderer.dispose();
  }
}
