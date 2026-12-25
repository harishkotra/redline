import { useEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { Edges, Line, OrbitControls, RoundedBox } from '@react-three/drei';
import * as THREE from 'three';
import { COLORS, nodeColor, type Finding, type Hypothesis, type ProtectedRoute, type RouteInfo } from '../types.ts';

export interface Pulse {
  route: string;
  t: number;
}

interface Props {
  routes: RouteInfo[];
  findings: Finding[];
  protectedRoutes: ProtectedRoute[];
  hypotheses: Hypothesis[];
  pulse: Pulse | null;
  onSelect: (route: RouteInfo | null) => void;
}

const ROOT: RouteInfo = { method: 'GET', path: '/', file: 'target/server.ts:55', line: 55 };
const keyOf = (r: RouteInfo) => `${r.method} ${r.path}`;

function positionsFor(routes: RouteInfo[]): Map<string, [number, number, number]> {
  const map = new Map<string, [number, number, number]>();
  const others = routes.filter((r) => r.path !== '/');
  const n = Math.max(1, others.length);
  others.forEach((r, i) => {
    const phi = Math.acos(1 - (2 * (i + 0.5)) / n);
    const theta = Math.PI * (1 + Math.sqrt(5)) * (i + 0.5);
    const R = 4.4;
    map.set(keyOf(r), [R * Math.sin(phi) * Math.cos(theta), R * Math.cos(phi) * 0.55, R * Math.sin(phi) * Math.sin(theta)]);
  });
  map.set('GET /', [0, 3.1, 0]);
  return map;
}

function CameraRig({ focus }: { focus: [number, number, number] | null }) {
  const controls = useRef<any>(null);
  const { camera } = useThree();
  const target = useRef(new THREE.Vector3(0, 0.8, 0));
  const desired = useRef(12);
  const focusKey = focus ? focus.join(',') : '';

  useEffect(() => {
    if (focus) {
      target.current.set(focus[0], focus[1], focus[2]);
      desired.current = 8.2;
    } else {
      target.current.set(0, 0.8, 0);
      desired.current = 12;
    }
  }, [focusKey]);

  useFrame(() => {
    const c = controls.current;
    if (!c) return;
    c.target.lerp(target.current, 0.05);
    const dir = camera.position.clone().sub(c.target);
    const dist = dir.length();
    const nextDist = THREE.MathUtils.lerp(dist, desired.current, 0.04);
    if (Math.abs(nextDist - dist) > 0.001) {
      camera.position.copy(c.target).add(dir.normalize().multiplyScalar(nextDist));
    }
    c.update();
  });

  return (
    <OrbitControls
      ref={controls}
      enablePan={false}
      enableZoom
      autoRotate
      autoRotateSpeed={0.22}
      minDistance={5}
      maxDistance={22}
      minPolarAngle={0.5}
      maxPolarAngle={2.2}
    />
  );
}

function EdgeLine({ a, b, routeKey, pulse }: { a: [number, number, number]; b: [number, number, number]; routeKey: string; pulse: Pulse | null }) {
  const ref = useRef<any>(null);
  const last = useRef(0);

  useEffect(() => {
    if (pulse && pulse.route === routeKey) last.current = performance.now();
  }, [pulse, routeKey]);

  useFrame(() => {
    const heat = Math.max(0, 1 - (performance.now() - last.current) / 1500);
    const m = ref.current?.material;
    if (m) {
      m.opacity = 0.13 + heat * 0.72;
      m.linewidth = 1 + heat * 2.4;
      m.needsUpdate = true;
      m.color.set(heat > 0.05 ? COLORS.discovered : '#2A313C');
    }
  });

  return (
    <Line
      ref={ref}
      points={[
        new THREE.Vector3(...a),
        new THREE.Vector3(...b),
      ]}
      color="#2A313C"
      lineWidth={1}
      transparent
      opacity={0.13}
    />
  );
}

function FindingEdge({ a, b, color }: { a: [number, number, number]; b: [number, number, number]; color: string }) {
  const ref = useRef<any>(null);
  useFrame((_, delta) => {
    const m = ref.current?.material;
    if (m) {
      m.dashOffset = (m.dashOffset ?? 0) - delta * 0.9;
      m.opacity = 0.75 + Math.sin(performance.now() / 380) * 0.15;
      m.needsUpdate = true;
    }
  });
  return (
    <Line
      ref={ref}
      points={[new THREE.Vector3(...a), new THREE.Vector3(...b)]}
      color={color}
      lineWidth={2.4}
      dashed
      dashSize={0.16}
      gapSize={0.1}
      transparent
      opacity={0.85}
    />
  );
}

function Node({
  position,
  route,
  color,
  state,
  pulse,
  onHover,
  onMove,
  onLeave,
  onSelect,
}: {
  position: [number, number, number];
  route: RouteInfo;
  color: string;
  state: string;
  pulse: Pulse | null;
  onHover: (r: RouteInfo | null) => void;
  onMove: (e: any) => void;
  onLeave: () => void;
  onSelect: (r: RouteInfo) => void;
}) {
  const group = useRef<THREE.Group>(null);
  const mat = useRef<THREE.MeshStandardMaterial>(null);
  const last = useRef(0);
  const ignite = useRef(0);
  const prevColor = useRef(color);
  const isRoot = route.path === '/';
  const size = isRoot ? 0.66 : 0.5;

  useEffect(() => {
    if (prevColor.current !== color) {
      ignite.current = performance.now();
      prevColor.current = color;
    }
  }, [color]);

  useEffect(() => {
    if (pulse && pulse.route === keyOf(route)) last.current = performance.now();
  }, [pulse, route]);

  useFrame(() => {
    const now = performance.now();
    const heat = Math.max(0, 1 - (now - last.current) / 900);
    const flash = Math.max(0, 1 - (now - ignite.current) / 1400);
    if (group.current) {
      const s = 1 + heat * 0.22 + flash * 0.18;
      group.current.scale.setScalar(s);
    }
    if (mat.current) {
      mat.current.emissiveIntensity = 0.5 + heat * 1.6 + flash * 1.8;
    }
  });

  return (
    <group position={position}>
      <group
        ref={group}
        onPointerOver={(e) => {
          e.stopPropagation();
          onHover(route);
          onMove(e);
        }}
        onPointerMove={onMove}
        onPointerOut={() => onLeave()}
        onClick={(e) => {
          e.stopPropagation();
          onSelect(route);
        }}
      >
        <RoundedBox args={[size, size, size]} radius={size * 0.18} smoothness={4}>
          <meshStandardMaterial
            ref={mat}
            color="#0E1117"
            emissive={color}
            emissiveIntensity={0.55}
            metalness={0.55}
            roughness={0.32}
          />
          <Edges color={color} lineWidth={1.4} transparent opacity={0.95} />
        </RoundedBox>
        <mesh position={[0, 0, 0]}>
          <sphereGeometry args={[size * 0.16, 16, 16]} />
          <meshBasicMaterial color={color} />
        </mesh>
      </group>
      <mesh position={[0, -0.55, 0]} rotation={[-Math.PI / 2, 0, 0]}>
        <ringGeometry args={[0.42, 0.46, 48]} />
        <meshBasicMaterial color={color} transparent opacity={0.22} side={THREE.DoubleSide} />
      </mesh>
      <mesh position={[0, -0.55, 0]}>
        <sphereGeometry args={[0.02, 8, 8]} />
        <meshBasicMaterial color={color} />
      </mesh>
    </group>
  );
}

export default function AttackGraph({ routes, findings, protectedRoutes, hypotheses, pulse, onSelect }: Props) {
  const [hover, setHover] = useState<{ route: RouteInfo; x: number; y: number } | null>(null);
  const [focus, setFocus] = useState<[number, number, number] | null>(null);

  const shown = routes.length === 0 ? [ROOT] : routes;
  const positions = useMemo(() => positionsFor(shown), [shown]);
  const rootPos = positions.get('GET /') ?? [0, 3.1, 0];

  // Ease the camera to the newest confirmed finding.
  const lastFinding = findings[findings.length - 1];
  useEffect(() => {
    if (lastFinding) {
      const p = positions.get(lastFinding.route) ?? positions.get(`${lastFinding.route}`) ?? null;
      const target = [...positions.entries()].find(([k]) => k.endsWith(` ${lastFinding.route}`))?.[1];
      if (target) setFocus(target as [number, number, number]);
    }
  }, [lastFinding?.id]);

  return (
    <div className="stage-canvas">
      <Canvas camera={{ position: [0, 4.2, 12.5], fov: 46 }} dpr={[1, 2]} gl={{ antialias: true, alpha: true, preserveDrawingBuffer: true }}>
        <ambientLight intensity={0.55} />
        <pointLight position={[6, 9, 7]} intensity={55} color="#9BE8FF" />
        <pointLight position={[-7, -4, -4]} intensity={22} color="#FF5470" />
        <fog attach="fog" args={['#08090B', 15, 30]} />
        <CameraRig focus={focus} />

        {shown
          .filter((r) => r.path !== '/')
          .map((r) => {
            const key = keyOf(r);
            const to = positions.get(key);
            if (!to) return null;
            const { color } = nodeColor(r.path, findings, protectedRoutes, hypotheses);
            const finding = findings.find((f) => f.route === r.path);
            if (finding) {
              return (
                <group key={`e-${key}`}>
                  <EdgeLine a={rootPos} b={to} routeKey={r.path} pulse={pulse} />
                  <FindingEdge
                    a={rootPos}
                    b={to}
                    color={finding.severity === 'critical' || finding.severity === 'high' ? COLORS.confirmed : COLORS.suspected}
                  />
                </group>
              );
            }
            return <EdgeLine key={`e-${key}`} a={rootPos} b={to} routeKey={r.path} pulse={pulse} />;
          })}

        {shown.map((r) => {
          const key = keyOf(r);
          const pos = positions.get(key);
          if (!pos) return null;
          const { color, state } = nodeColor(r.path, findings, protectedRoutes, hypotheses);
          return (
            <Node
              key={key}
              position={pos}
              route={r}
              color={color}
              state={state}
              pulse={pulse}
              onHover={(route) => (route ? setHover((h) => (h ? { ...h, route } : null)) : setHover(null))}
              onMove={(e) => {
                const x = (e as any).clientX ?? e.nativeEvent?.clientX ?? 0;
                const y = (e as any).clientY ?? e.nativeEvent?.clientY ?? 0;
                setHover((h) => (h ? { ...h, x, y } : h));
              }}
              onLeave={() => setHover(null)}
              onSelect={(route) => {
                const p = positions.get(keyOf(route));
                if (p) setFocus(p as [number, number, number]);
                onSelect(route);
              }}
            />
          );
        })}
      </Canvas>

      {hover && (
        <div className="node-tooltip" style={{ left: hover.x + 14, top: hover.y - 12 }}>
          <div className="tt-method">{hover.route.method}</div>
          <div className="tt-path">{hover.route.path}</div>
          <div className="tt-file">{hover.route.file}</div>
        </div>
      )}

      <div className="vignette" />
      <div className="stage-legend">
        {[
          ['discovered', COLORS.discovered],
          ['suspected', COLORS.suspected],
          ['confirmed', COLORS.confirmed],
          ['protected', COLORS.protected],
        ].map(([label, color]) => (
          <span key={label}>
            <i style={{ background: color }} /> {label}
          </span>
        ))}
      </div>
    </div>
  );
}
