"use client";

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import type { SceneGraph, ScenePoint } from "@/lib/scene-graph";
import { Localized } from "@/components/LocaleProvider";

type CameraPreset = "overview" | "front" | "living";
type ControlMap = "depth" | "edge" | "semantic";

type Props = {
  graph: SceneGraph;
  selectedObjectId?: string;
  onSelectObject: (id: string) => void;
  onMoveObject: (id: string, point: ScenePoint) => void;
  onNotice: (message: string, error?: boolean) => void;
};

const colors = {
  wall: 0xe9e4da,
  floor: 0xd7d1c5,
  furniture: 0xa18b70,
  appliance: 0x74818a,
  selected: 0xe9783d,
};

export function BoxSceneStudio({ graph, selectedObjectId, onSelectObject, onMoveObject, onNotice }: Props) {
  const mountRef = useRef<HTMLDivElement>(null);
  const runtimeRef = useRef<{ renderer: THREE.WebGLRenderer; scene: THREE.Scene; camera: THREE.PerspectiveCamera; controls: OrbitControls } | null>(null);
  const [cameraPreset, setCameraPreset] = useState<CameraPreset>("overview");
  const cameraPresetRef = useRef<CameraPreset>("overview");
  const handlersRef = useRef({ onSelectObject, onMoveObject, selectedObjectId });
  const cameraStateRef = useRef<{ position: THREE.Vector3; target: THREE.Vector3; width: number; depth: number } | null>(null);

  useEffect(() => { handlersRef.current = { onSelectObject, onMoveObject, selectedObjectId }; }, [onSelectObject, onMoveObject, selectedObjectId]);

  useEffect(() => {
    const mount = mountRef.current;
    if (!mount) return;
    const scene = new THREE.Scene();
    scene.background = new THREE.Color(0xf4f1eb);
    const camera = new THREE.PerspectiveCamera(44, 1, .05, 80);
    const renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    mount.appendChild(renderer.domElement);

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.maxPolarAngle = Math.PI / 2.02;
    controls.minDistance = 3;
    controls.maxDistance = 24;
    controls.target.set(0, .65, 0);

    const ambient = new THREE.HemisphereLight(0xffffff, 0x9a8d78, 2.4);
    scene.add(ambient);
    const sun = new THREE.DirectionalLight(0xffffff, 3.2);
    sun.position.set(-5, 10, 7);
    sun.castShadow = true;
    scene.add(sun);

    const ground = new THREE.Mesh(
      new THREE.BoxGeometry(graph.width + .8, .08, graph.depth + .8),
      new THREE.MeshStandardMaterial({ color: 0xc8c0b2, roughness: .92 }),
    );
    ground.position.y = -.06;
    ground.receiveShadow = true;
    ground.userData.semantic = "ground";
    scene.add(ground);

    graph.rooms.forEach((room, index) => {
      const shape = new THREE.Shape();
      room.polygon.forEach((point, pointIndex) => {
        if (pointIndex === 0) shape.moveTo(point.x, -point.z);
        else shape.lineTo(point.x, -point.z);
      });
      shape.closePath();
      const floor = new THREE.Mesh(
        new THREE.ShapeGeometry(shape),
        new THREE.MeshStandardMaterial({ color: index % 2 ? 0xd8d2c7 : colors.floor, roughness: .9 }),
      );
      floor.rotation.x = -Math.PI / 2;
      floor.position.y = .015;
      floor.receiveShadow = true;
      floor.userData.semantic = "floor";
      scene.add(floor);
    });

    graph.walls.forEach((wall) => {
      const dx = wall.end.x - wall.start.x;
      const dz = wall.end.z - wall.start.z;
      const length = Math.hypot(dx, dz);
      if (length < .03) return;
      const ux = dx / length; const uz = dz / length;
      const projection = (point: ScenePoint) => (point.x - wall.start.x) * ux + (point.z - wall.start.z) * uz;
      const distance = (point: ScenePoint) => Math.abs((point.x - wall.start.x) * uz - (point.z - wall.start.z) * ux);
      const intervals = graph.openings.flatMap((opening) => {
        if (distance(opening.start) > .09 || distance(opening.end) > .09) return [];
        const from = Math.max(0, Math.min(projection(opening.start), projection(opening.end)));
        const to = Math.min(length, Math.max(projection(opening.start), projection(opening.end)));
        return to - from > .18 ? [{ from, to, opening }] : [];
      }).sort((a, b) => a.from - b.from);
      const addWallPiece = (from: number, to: number, bottom: number, top: number) => {
        if (to - from < .025 || top - bottom < .025) return;
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(to - from, top - bottom, Math.max(.08, wall.thickness)), new THREE.MeshStandardMaterial({ color: colors.wall, roughness: .82 }));
        const center = (from + to) / 2;
        mesh.position.set(wall.start.x + ux * center, bottom + (top - bottom) / 2, wall.start.z + uz * center);
        mesh.rotation.y = -Math.atan2(dz, dx); mesh.castShadow = true; mesh.receiveShadow = true; mesh.userData.semantic = "wall"; scene.add(mesh);
      };
      if (!intervals.length) { addWallPiece(0, length, 0, wall.height); return; }
      let cursor = 0;
      intervals.forEach(({ from, to, opening }) => {
        addWallPiece(cursor, from, 0, wall.height);
        const openingTop = Math.min(wall.height, opening.sillHeight + opening.openingHeight);
        if (opening.sillHeight > 0) addWallPiece(from, to, 0, Math.min(wall.height, opening.sillHeight));
        if (openingTop < wall.height) addWallPiece(from, to, openingTop, wall.height);
        cursor = Math.max(cursor, to);
      });
      addWallPiece(cursor, length, 0, wall.height);
    });

    graph.openings.forEach((opening) => {
      const dx = opening.end.x - opening.start.x;
      const dz = opening.end.z - opening.start.z;
      const length = Math.max(.18, Math.hypot(dx, dz));
      const markerHeight = opening.kind === "door" ? 1.95 : 1.05;
      const mesh = new THREE.Mesh(
        new THREE.BoxGeometry(length, markerHeight, .055),
        new THREE.MeshBasicMaterial({ color: opening.kind === "door" ? 0x2db86c : 0x22d3ee, transparent: true, opacity: .86 }),
      );
      mesh.position.set((opening.start.x + opening.end.x) / 2, opening.kind === "door" ? markerHeight / 2 : 1.55, (opening.start.z + opening.end.z) / 2);
      mesh.rotation.y = -Math.atan2(dz, dx);
      mesh.userData.semantic = opening.kind;
      scene.add(mesh);
    });

    graph.objects.forEach((item) => {
      const selected = item.id === handlersRef.current.selectedObjectId;
      const material = new THREE.MeshStandardMaterial({
        color: selected ? colors.selected : item.category === "家电" ? colors.appliance : colors.furniture,
        roughness: .68,
      });
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(item.width, item.height, item.depth), material);
      mesh.position.set(item.center.x, item.height / 2, item.center.z);
      // Three's positive Y rotation is opposite to clockwise plan rotation.
      mesh.rotation.y = -THREE.MathUtils.degToRad(item.rotation);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.userData = { objectId: item.id, editable: item.editable, semantic: item.category === "家电" ? "appliance" : "furniture" };
      scene.add(mesh);
    });

    const applyCamera = (preset: CameraPreset) => {
      if (preset === "front") camera.position.set(0, 3.5, graph.depth * .95);
      else if (preset === "living") {
        const living = graph.rooms.find((room) => /客厅|living/i.test(`${room.name} ${room.kind}`)) || graph.rooms[0];
        camera.position.set((living?.center.x || 0) + 2.8, 1.65, (living?.center.z || 0) + 2.8);
        controls.target.set(living?.center.x || 0, .8, living?.center.z || 0);
      } else camera.position.set(graph.width * .72, 9.2, graph.depth * .78);
      if (preset !== "living") controls.target.set(0, .65, 0);
      controls.update();
    };
    applyCamera(cameraPresetRef.current);
    const savedCamera = cameraStateRef.current;
    if (savedCamera && savedCamera.width === graph.width && savedCamera.depth === graph.depth) {
      camera.position.copy(savedCamera.position);
      controls.target.copy(savedCamera.target);
      controls.update();
    }

    const raycaster = new THREE.Raycaster();
    const pointer = new THREE.Vector2();
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
    let dragging: THREE.Object3D | null = null;
    let moved = false;
    let dragPointerId: number | null = null;
    const dragOrigin = new THREE.Vector3();
    const dragOffset = new THREE.Vector3();
    const updatePointer = (event: PointerEvent) => {
      const rect = renderer.domElement.getBoundingClientRect();
      pointer.set((event.clientX - rect.left) / rect.width * 2 - 1, -((event.clientY - rect.top) / rect.height) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
    };
    const pointerDown = (event: PointerEvent) => {
      if (event.button !== 0 || dragging) return;
      updatePointer(event);
      const hit = raycaster.intersectObjects(scene.children, false).find((entry) => entry.object.userData.objectId);
      if (!hit) return;
      handlersRef.current.onSelectObject(String(hit.object.userData.objectId));
      if (hit.object.userData.editable) {
        dragging = hit.object;
        dragPointerId = event.pointerId;
        dragOrigin.copy(dragging.position);
        const point = raycaster.ray.intersectPlane(plane, new THREE.Vector3());
        dragOffset.set(point ? dragging.position.x - point.x : 0, 0, point ? dragging.position.z - point.z : 0);
        moved = false;
        controls.enabled = false;
        renderer.domElement.setPointerCapture(event.pointerId);
      }
    };
    const pointerMove = (event: PointerEvent) => {
      if (!dragging || event.pointerId !== dragPointerId) return;
      updatePointer(event);
      const point = new THREE.Vector3();
      if (raycaster.ray.intersectPlane(plane, point)) {
        dragging.position.x = Math.max(-graph.width / 2, Math.min(graph.width / 2, point.x + dragOffset.x));
        dragging.position.z = Math.max(-graph.depth / 2, Math.min(graph.depth / 2, point.z + dragOffset.z));
        moved = dragging.position.distanceTo(dragOrigin) > .01;
      }
    };
    const pointerUp = (event: PointerEvent) => {
      if (!dragging || event.pointerId !== dragPointerId) return;
      const id = String(dragging.userData.objectId);
      const destination = { x: dragging.position.x, z: dragging.position.z };
      // Display only persisted positions after release; a failed save must not leave a phantom move.
      dragging.position.copy(dragOrigin);
      dragging = null;
      dragPointerId = null;
      controls.enabled = true;
      if (renderer.domElement.hasPointerCapture(event.pointerId)) renderer.domElement.releasePointerCapture(event.pointerId);
      if (moved) handlersRef.current.onMoveObject(id, destination);
    };
    const pointerCancel = (event: PointerEvent) => {
      if (!dragging || event.pointerId !== dragPointerId) return;
      dragging.position.copy(dragOrigin);
      dragging = null;
      dragPointerId = null;
      controls.enabled = true;
      if (renderer.domElement.hasPointerCapture(event.pointerId)) renderer.domElement.releasePointerCapture(event.pointerId);
    };
    renderer.domElement.addEventListener("pointerdown", pointerDown, true);
    renderer.domElement.addEventListener("pointermove", pointerMove);
    renderer.domElement.addEventListener("pointerup", pointerUp);
    renderer.domElement.addEventListener("pointercancel", pointerCancel);
    renderer.domElement.addEventListener("lostpointercapture", pointerCancel);

    let frame = 0;
    const resize = () => {
      const width = Math.max(1, mount.clientWidth);
      const height = Math.max(1, mount.clientHeight);
      renderer.setSize(width, height, false);
      camera.aspect = width / height;
      camera.updateProjectionMatrix();
    };
    const observer = new ResizeObserver(resize);
    observer.observe(mount);
    resize();
    const animate = () => { controls.update(); renderer.render(scene, camera); frame = requestAnimationFrame(animate); };
    animate();
    runtimeRef.current = { renderer, scene, camera, controls };
    return () => {
      cameraStateRef.current = { position: camera.position.clone(), target: controls.target.clone(), width: graph.width, depth: graph.depth };
      runtimeRef.current = null;
      cancelAnimationFrame(frame);
      observer.disconnect();
      renderer.domElement.removeEventListener("pointerdown", pointerDown, true);
      renderer.domElement.removeEventListener("pointermove", pointerMove);
      renderer.domElement.removeEventListener("pointerup", pointerUp);
      renderer.domElement.removeEventListener("pointercancel", pointerCancel);
      renderer.domElement.removeEventListener("lostpointercapture", pointerCancel);
      controls.dispose();
      scene.traverse((object) => {
        if (object instanceof THREE.Mesh) {
          object.geometry.dispose();
          const materials = Array.isArray(object.material) ? object.material : [object.material];
          materials.forEach((material) => material.dispose());
        }
      });
      renderer.dispose();
      renderer.domElement.remove();
    };
  }, [graph]);

  useEffect(() => {
    runtimeRef.current?.scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh) || !object.userData.objectId || !(object.material instanceof THREE.MeshStandardMaterial)) return;
      object.material.color.setHex(object.userData.objectId === selectedObjectId ? colors.selected : object.userData.semantic === "appliance" ? colors.appliance : colors.furniture);
    });
  }, [graph, selectedObjectId]);

  function chooseCamera(preset: CameraPreset) {
    cameraPresetRef.current = preset;
    setCameraPreset(preset);
    const runtime = runtimeRef.current;
    if (!runtime) return;
    const { camera, controls } = runtime;
    if (preset === "front") camera.position.set(0, 3.5, graph.depth * .95);
    else if (preset === "living") {
      const living = graph.rooms.find((room) => /客厅|living/i.test(`${room.name} ${room.kind}`)) || graph.rooms[0];
      camera.position.set((living?.center.x || 0) + 2.8, 1.65, (living?.center.z || 0) + 2.8);
      controls.target.set(living?.center.x || 0, .8, living?.center.z || 0);
    } else camera.position.set(graph.width * .72, 9.2, graph.depth * .78);
    if (preset !== "living") controls.target.set(0, .65, 0);
    controls.update();
  }

  function exportControlMap(kind: ControlMap) {
    const runtime = runtimeRef.current;
    if (!runtime) return;
    const { renderer, scene, camera } = runtime;
    const oldBackground = scene.background;
    const oldOverride = scene.overrideMaterial;
    const oldMaterials = new Map<THREE.Mesh, THREE.Material | THREE.Material[]>();
    scene.traverse((object) => {
      if (!(object instanceof THREE.Mesh)) return;
      oldMaterials.set(object, object.material);
      if (kind === "semantic") {
        const color = object.userData.semantic === "wall" ? 0xff6b6b : object.userData.semantic === "floor" || object.userData.semantic === "ground" ? 0x4dabf7 : object.userData.semantic === "appliance" ? 0xffd43b : 0x69db7c;
        object.material = new THREE.MeshBasicMaterial({ color });
      }
    });
    if (kind === "depth") scene.overrideMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    if (kind === "edge") scene.overrideMaterial = new THREE.MeshBasicMaterial({ color: 0x111111, wireframe: true });
    scene.background = new THREE.Color(kind === "edge" ? 0xffffff : 0x000000);
    renderer.render(scene, camera);
    const link = document.createElement("a");
    link.download = `fangcun-${kind}-control.png`;
    link.href = renderer.domElement.toDataURL("image/png");
    link.click();
    scene.overrideMaterial = oldOverride;
    scene.background = oldBackground;
    oldMaterials.forEach((material, mesh) => { if (mesh.material !== material) { const current = Array.isArray(mesh.material) ? mesh.material : [mesh.material]; current.forEach((item) => item.dispose()); mesh.material = material; } });
    onNotice(`${kind === "depth" ? "深度" : kind === "edge" ? "边缘" : "语义"}控制图已导出。`);
  }

  return <Localized><div className="box-scene-shell">
    <div className="box-scene-actions" aria-label="三维视图控制">
      <div><button className={cameraPreset === "overview" ? "active" : ""} onClick={() => chooseCamera("overview")}>俯视</button><button className={cameraPreset === "front" ? "active" : ""} onClick={() => chooseCamera("front")}>正面</button><button className={cameraPreset === "living" ? "active" : ""} onClick={() => chooseCamera("living")}>客厅</button></div>
      <div><button onClick={() => exportControlMap("depth")}>深度图</button><button onClick={() => exportControlMap("edge")}>边缘图</button><button onClick={() => exportControlMap("semantic")}>语义图</button></div>
    </div>
    <div ref={mountRef} className="box-scene-canvas" />
    <span className="surface-hint">拖动已上传的家电体块；空白处拖动旋转视角，滚轮缩放</span>
  </div></Localized>;
}
