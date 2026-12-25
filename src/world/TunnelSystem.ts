import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { STATION_PORTAL_Z } from './MetroGeometry';

const TUBE_LENGTH = 360;
const TUBE_HALF_LEN = TUBE_LENGTH / 2;
const SCROLL_PERIOD = 12;

function translatedBox(
  sx: number,
  sy: number,
  sz: number,
  x: number,
  y: number,
  z: number,
): THREE.BufferGeometry {
  const g = new THREE.BoxGeometry(sx, sy, sz);
  g.translate(x, y, z);
  return g;
}

function mergeAndDispose(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const merged = mergeGeometries(parts, false);
  for (const p of parts) p.dispose();
  if (!merged) {
    throw new Error('Failed to merge tunnel geometries.');
  }
  return merged;
}

export class TunnelSystem {
  private readonly tubes: THREE.Group[] = [];
  private readonly planeMin = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
  private readonly planeMax = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);
  private readonly geometries: THREE.BufferGeometry[] = [];
  private readonly materials: THREE.Material[] = [];

  constructor(private readonly scene: THREE.Scene) {
    const clippingPlanes = [this.planeMin, this.planeMax];

    const concreteMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#3A4049',
        roughness: 0.92,
        metalness: 0.04,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    const ribMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#2E333B',
        roughness: 0.9,
        metalness: 0.06,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    const steelMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#8E96A2',
        roughness: 0.34,
        metalness: 0.85,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    const sleeperMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#52575F',
        roughness: 0.92,
        metalness: 0.04,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    const trayMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#4A515C',
        roughness: 0.65,
        metalness: 0.45,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    const catenaryMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#B87333',
        roughness: 0.4,
        metalness: 0.8,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    const tunnelLightMat = this.trackMat(
      new THREE.MeshStandardMaterial({
        color: '#FFFFFF',
        emissive: '#DDEBFF',
        emissiveIntensity: 2.4,
        roughness: 0.2,
        metalness: 0.0,
        clippingPlanes,
        clipIntersection: true,
      }),
    );

    // Merged static concrete shell (floor, outer wall, inner wall, ceiling, evacuation walkway)
    const concreteGeo = this.trackGeo(
      mergeAndDispose([
        translatedBox(5.0, 0.2, TUBE_LENGTH, 0, -1.25, 0),
        translatedBox(0.3, 5.6, TUBE_LENGTH, -2.5, 1.65, 0),
        translatedBox(0.3, 5.6, TUBE_LENGTH, 2.5, 1.65, 0),
        translatedBox(5.3, 0.3, TUBE_LENGTH, 0, 4.55, 0),
        translatedBox(0.6, 0.95, TUBE_LENGTH, -2.05, -0.675, 0),
      ]),
    );

    // Merged U-frame concrete rib (instanced every 6m)
    const ribGeo = this.trackGeo(
      mergeAndDispose([
        translatedBox(0.35, 5.6, 0.45, -2.25, 1.65, 0),
        translatedBox(0.35, 5.6, 0.45, 2.25, 1.65, 0),
        translatedBox(4.85, 0.4, 0.45, 0, 4.2, 0),
      ]),
    );

    // Merged steel rails & evacuation walkway handrail
    const steelGeo = this.trackGeo(
      mergeAndDispose([
        translatedBox(0.07, 0.14, TUBE_LENGTH, -0.7175, -0.96, 0),
        translatedBox(0.07, 0.14, TUBE_LENGTH, 0.7175, -0.96, 0),
        translatedBox(0.05, 0.05, TUBE_LENGTH, -2.25, 0.85, 0),
      ]),
    );

    // Sleeper geometry (instanced every 0.6m => 600 instances, divides 12)
    const sleeperGeo = this.trackGeo(new THREE.BoxGeometry(2.2, 0.14, 0.24));

    // Merged cable trays (3 on outer -X wall, 1 on inner +X wall)
    const trayGeo = this.trackGeo(
      mergeAndDispose([
        translatedBox(0.35, 0.06, TUBE_LENGTH, -2.15, 0.9, 0),
        translatedBox(0.35, 0.06, TUBE_LENGTH, -2.15, 1.25, 0),
        translatedBox(0.35, 0.06, TUBE_LENGTH, -2.15, 1.6, 0),
        translatedBox(0.35, 0.06, TUBE_LENGTH, 2.15, 1.6, 0),
      ]),
    );

    // Merged catenary contact + messenger wires
    const catenaryGeo = this.trackGeo(
      mergeAndDispose([
        translatedBox(0.02, 0.02, TUBE_LENGTH, 0, 3.78, 0),
        translatedBox(0.02, 0.02, TUBE_LENGTH, 0, 4.15, 0),
      ]),
    );

    const dropperGeo = this.trackGeo(new THREE.BoxGeometry(0.01, 0.37, 0.01));
    const lightGeo = this.trackGeo(new THREE.BoxGeometry(0.12, 0.1, 1.2));

    const dummy = new THREE.Object3D();

    for (let t = 0; t < 2; t++) {
      const tube = new THREE.Group();
      tube.name = `tunnel-tube-${t}`;

      tube.add(new THREE.Mesh(concreteGeo, concreteMat));
      tube.add(new THREE.Mesh(steelGeo, steelMat));
      tube.add(new THREE.Mesh(trayGeo, trayMat));
      tube.add(new THREE.Mesh(catenaryGeo, catenaryMat));

      // Ribs every 6m (60 instances)
      const ribCount = TUBE_LENGTH / 6;
      const ribs = new THREE.InstancedMesh(ribGeo, ribMat, ribCount);
      for (let i = 0; i < ribCount; i++) {
        dummy.position.set(0, 0, -TUBE_HALF_LEN + i * 6 + 3);
        dummy.rotation.set(0, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        ribs.setMatrixAt(i, dummy.matrix);
      }
      ribs.instanceMatrix.needsUpdate = true;
      tube.add(ribs);

      // Sleepers every 0.6m (600 instances)
      const sleeperCount = Math.round(TUBE_LENGTH / 0.6);
      const sleepers = new THREE.InstancedMesh(sleeperGeo, sleeperMat, sleeperCount);
      for (let i = 0; i < sleeperCount; i++) {
        dummy.position.set(0, -1.08, -TUBE_HALF_LEN + i * 0.6 + 0.3);
        dummy.updateMatrix();
        sleepers.setMatrixAt(i, dummy.matrix);
      }
      sleepers.instanceMatrix.needsUpdate = true;
      tube.add(sleepers);

      // Catenary droppers every 6m (60 instances)
      const droppers = new THREE.InstancedMesh(dropperGeo, catenaryMat, ribCount);
      for (let i = 0; i < ribCount; i++) {
        dummy.position.set(0, 3.965, -TUBE_HALF_LEN + i * 6 + 3);
        dummy.updateMatrix();
        droppers.setMatrixAt(i, dummy.matrix);
      }
      droppers.instanceMatrix.needsUpdate = true;
      tube.add(droppers);

      // Cool-white recessed tunnel lights every 12m (30 instances)
      const lightCount = TUBE_LENGTH / SCROLL_PERIOD;
      const lights = new THREE.InstancedMesh(lightGeo, tunnelLightMat, lightCount);
      for (let i = 0; i < lightCount; i++) {
        dummy.position.set(-2.3, 2.7, -TUBE_HALF_LEN + i * SCROLL_PERIOD + 6);
        dummy.updateMatrix();
        lights.setMatrixAt(i, dummy.matrix);
      }
      lights.instanceMatrix.needsUpdate = true;
      tube.add(lights);

      this.tubes.push(tube);
      this.scene.add(tube);
    }

    this.setStationHole(0);
  }

  public configure(trackXs: number[]): void {
    for (let i = 0; i < this.tubes.length; i++) {
      const tube = this.tubes[i];
      if (i < trackXs.length) {
        const tx = trackXs[i];
        tube.visible = true;
        tube.position.x = tx;
        tube.rotation.y = tx > 0 ? Math.PI : 0;
      } else {
        tube.visible = false;
      }
    }
  }

  public setScroll(offsetZ: number): void {
    const wrapped = (((offsetZ % SCROLL_PERIOD) + SCROLL_PERIOD) % SCROLL_PERIOD) - SCROLL_PERIOD / 2;
    for (let i = 0; i < this.tubes.length; i++) {
      this.tubes[i].position.z = wrapped;
    }
  }

  public setStationHole(centerZ: number | null): void {
    if (centerZ === null) {
      this.planeMin.constant = 1e6;
      this.planeMax.constant = -(1e6 + 1);
      return;
    }
    const zMin = centerZ - STATION_PORTAL_Z;
    const zMax = centerZ + STATION_PORTAL_Z;
    this.planeMin.constant = zMin;
    this.planeMax.constant = -zMax;
  }

  public dispose(): void {
    for (const tube of this.tubes) {
      this.scene.remove(tube);
    }
    for (const g of this.geometries) g.dispose();
    for (const m of this.materials) m.dispose();
  }

  private trackGeo<T extends THREE.BufferGeometry>(g: T): T {
    this.geometries.push(g);
    return g;
  }

  private trackMat<T extends THREE.Material>(m: T): T {
    this.materials.push(m);
    return m;
  }
}
