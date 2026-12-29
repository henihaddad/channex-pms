/**
 * Drawn scenes that stand in for photographs in the sample portfolio, so a screenshot needs no
 * network and no licence. `/api/v1/sample/photos/<name>` serves them.
 */
interface Scene {
  sky: [string, string];
  ground: string;
  shapes: string;
}

const sun = (x: number, y: number, r: number, c: string) =>
  `<circle cx="${String(x)}" cy="${String(y)}" r="${String(r)}" fill="${c}"/>`;
const roofs = (y: number, walls: string[], roof: string) =>
  walls
    .map((w, i) => {
      const x = i * 170 - 30;
      const h = 190 + ((i * 53) % 90);
      const top = y - h;
      const windows = [0, 1]
        .flatMap((c) =>
          [0, 1, 2].map(
            (r) =>
              `<rect x="${String(x + 30 + c * 66)}" y="${String(top + 34 + r * 62)}" width="34" height="42" rx="3" fill="#2f4858" opacity=".55"/>`,
          ),
        )
        .join("");
      return `<rect x="${String(x)}" y="${String(top)}" width="160" height="${String(h + 60)}" fill="${w}"/><polygon points="${String(x - 10)},${String(top)} ${String(x + 80)},${String(top - 56)} ${String(x + 170)},${String(top)}" fill="${roof}"/>${windows}`;
    })
    .join("");
const room = (wall: string, floor: string, inner: string) =>
  `<rect width="800" height="600" fill="${wall}"/><rect y="430" width="800" height="170" fill="${floor}"/>${inner}`;
const window_ = (x: number, y: number) =>
  `<rect x="${String(x)}" y="${String(y)}" width="190" height="210" rx="6" fill="#fff"/><rect x="${String(x + 12)}" y="${String(y + 12)}" width="166" height="186" fill="#bfe0ea"/><rect x="${String(x + 90)}" y="${String(y + 12)}" width="10" height="186" fill="#fff"/><path d="M${String(x + 12)} ${String(y + 150)} q60 -50 166 -8 v56 h-166 z" fill="#7fb7a4"/>`;

const SCENES: Record<string, Scene | string> = {
  alfama: {
    sky: ["#f9d9a8", "#e98f6b"],
    ground: "#b9654a",
    shapes:
      sun(620, 170, 60, "#fff1cf") +
      roofs(560, ["#f3e3c9", "#e8b48b", "#f7efe2", "#d99a7a", "#efd5b4"], "#b5533c"),
  },
  facade: {
    sky: ["#cfe6ee", "#f4ead6"],
    ground: "#cdbfa6",
    shapes: roofs(560, ["#7fb0a8", "#f2dcb8", "#7fb0a8", "#f7efe2", "#9cc3bb"], "#a5563f"),
  },
  tram: {
    sky: ["#f7e3bd", "#f0b98a"],
    ground: "#8d8177",
    shapes:
      roofs(470, ["#f2dfc2", "#d8a585", "#efe3cf", "#c98a6d", "#f2dfc2"], "#9d4d3a") +
      `<rect x="230" y="330" width="330" height="170" rx="16" fill="#f0b323"/><rect x="230" y="330" width="330" height="38" rx="16" fill="#fff6dd"/><g fill="#2f4858" opacity=".8"><rect x="254" y="378" width="66" height="54"/><rect x="334" y="378" width="66" height="54"/><rect x="414" y="378" width="66" height="54"/><rect x="494" y="378" width="44" height="54"/></g><circle cx="300" cy="506" r="20" fill="#333"/><circle cx="490" cy="506" r="20" fill="#333"/>`,
  },
  rooftop: {
    sky: ["#7fb4d6", "#f8dcb0"],
    ground: "#c9b79c",
    shapes:
      sun(170, 230, 54, "#fff5d8") +
      roofs(430, ["#efe0c6", "#dca582", "#f6ecdc", "#cf8d6e", "#efe0c6"], "#b15a41") +
      `<rect y="420" width="800" height="180" fill="#d8c7ab"/><rect x="120" y="440" width="220" height="60" rx="14" fill="#fff"/><rect x="430" y="455" width="110" height="46" rx="23" fill="#2e7d73"/><path d="M640 520 q-10 -120 40 -160 q10 90 -10 160z" fill="#3f8f6f"/>`,
  },
  terrace: {
    sky: ["#a8d3e6", "#fdf0d8"],
    ground: "#d9c4a4",
    shapes: `<path d="M0 360 q200 -90 420 -20 t380 -20 v280 h-800z" fill="#7fae9a"/><rect y="430" width="800" height="170" fill="#e4d2b5"/><g stroke="#fff" stroke-width="8"><path d="M0 400h800M60 400v60M180 400v60M300 400v60M420 400v60M540 400v60M660 400v60"/></g><circle cx="410" cy="500" r="64" fill="#fff"/><rect x="250" y="480" width="70" height="70" rx="12" fill="#2e7d73"/><rect x="500" y="480" width="70" height="70" rx="12" fill="#2e7d73"/>`,
  },
  garden: {
    sky: ["#bfe3ef", "#eef7e6"],
    ground: "#8fbf7a",
    shapes: `<rect x="430" y="190" width="340" height="250" fill="#f7efe2"/><polygon points="410,190 600,90 790,190" fill="#b5533c"/><rect x="560" y="300" width="80" height="140" fill="#2e7d73"/><rect x="460" y="240" width="60" height="70" fill="#9ccad8"/><rect x="680" y="240" width="60" height="70" fill="#9ccad8"/><circle cx="150" cy="260" r="110" fill="#5f9e6e"/><rect x="138" y="340" width="24" height="110" fill="#7a5a3e"/><circle cx="300" cy="390" r="56" fill="#76b07f"/><circle cx="350" cy="420" r="40" fill="#8cc48f"/>`,
  },
  living: room(
    "#f4ece0",
    "#c9a37c",
    window_(90, 90) +
      `<rect x="330" y="330" width="380" height="130" rx="24" fill="#2e7d73"/><rect x="350" y="280" width="340" height="90" rx="22" fill="#36907f"/><rect x="390" y="310" width="80" height="60" rx="10" fill="#f3c98b"/><circle cx="620" cy="150" r="46" fill="#f1d9b0"/><ellipse cx="400" cy="530" rx="240" ry="40" fill="#e9dcc7"/>`,
  ),
  bedroom: room(
    "#e9eef0",
    "#d8bd9b",
    window_(540, 80) +
      `<rect x="110" y="250" width="380" height="80" rx="16" fill="#b88a63"/><rect x="100" y="320" width="400" height="150" rx="18" fill="#fff"/><rect x="100" y="380" width="400" height="100" rx="18" fill="#8fb9c4"/><rect x="140" y="300" width="130" height="54" rx="14" fill="#fdfaf4"/><rect x="320" y="300" width="130" height="54" rx="14" fill="#fdfaf4"/>`,
  ),
  kitchen: room(
    "#f7f2e8",
    "#cbb291",
    `<rect x="0" y="330" width="800" height="150" fill="#2f5d62"/><rect y="318" width="800" height="22" fill="#e7dccb"/><rect x="60" y="80" width="300" height="130" fill="#3a7076"/><rect x="430" y="80" width="300" height="130" fill="#3a7076"/><rect x="330" y="360" width="140" height="110" rx="6" fill="#20393c"/><circle cx="600" cy="300" r="26" fill="#e07a5f"/><circle cx="650" cy="302" r="22" fill="#f2cc8f"/>`,
  ),
  bath: room(
    "#dcebea",
    "#b9cfcd",
    `<rect x="120" y="330" width="420" height="130" rx="60" fill="#fff"/><rect x="600" y="120" width="130" height="170" rx="65" fill="#f7fbfb"/><rect x="600" y="330" width="130" height="30" rx="10" fill="#c79c74"/><path d="M200 150 v170" stroke="#9db8b6" stroke-width="10"/><circle cx="200" cy="140" r="30" fill="#9db8b6"/>`,
  ),
  river: {
    sky: ["#f6d6a6", "#e9a77c"],
    ground: "#5b8ea6",
    shapes:
      roofs(420, ["#f0cf9f", "#d88a63", "#f6e6c9", "#c46a4e", "#e9b98d"], "#8c3f31") +
      `<rect y="410" width="800" height="190" fill="#5b8ea6"/><path d="M0 460 q100 -16 200 0 t200 0 t200 0 t200 0" stroke="#fff" stroke-opacity=".35" stroke-width="6" fill="none"/><path d="M250 500 h220 l-30 40 h-160z" fill="#7a4b32"/><path d="M350 500 v-110 l80 100z" fill="#fff"/>`,
  },
  sea: {
    sky: ["#8fd0ea", "#fdf3dc"],
    ground: "#2f86a6",
    shapes:
      sun(560, 160, 50, "#fff7dd") +
      `<rect y="320" width="800" height="280" fill="#2f86a6"/><path d="M0 520 q200 -70 420 -20 t380 0 v100 h-800z" fill="#f0dcb4"/><path d="M0 380 q100 -14 200 0 t200 0 t200 0 t200 0" stroke="#fff" stroke-opacity=".5" stroke-width="6" fill="none"/>`,
  },
  surf: {
    sky: ["#f9c98c", "#f4977a"],
    ground: "#2b6f8f",
    shapes:
      sun(400, 250, 80, "#ffe9b8") +
      `<rect y="330" width="800" height="270" fill="#2b6f8f"/><path d="M0 470 C160 340 330 360 470 470 S 730 560 800 470 V600 H0z" fill="#3f93b3"/><path d="M60 460 C200 370 330 390 440 470" stroke="#fff" stroke-width="14" fill="none"/><ellipse cx="560" cy="450" rx="70" ry="11" transform="rotate(-14 560 450)" fill="#fff3d6"/>`,
  },
  forest: {
    sky: ["#d9ead9", "#a9c9b2"],
    ground: "#5a8461",
    shapes:
      [40, 170, 300, 560, 690]
        .map(
          (x, i) =>
            `<polygon points="${String(x)},470 ${String(x + 70)},${String(130 + i * 18)} ${String(x + 140)},470" fill="${i % 2 ? "#3f6f50" : "#4f8560"}"/>`,
        )
        .join("") +
      `<rect x="360" y="350" width="220" height="130" fill="#d8c5a5"/><polygon points="340,350 470,260 600,350" fill="#6b4a3a"/><rect x="440" y="400" width="50" height="80" fill="#3c5a45"/>`,
  },
  breakfast: room(
    "#fbf1e0",
    "#b98d62",
    `<rect x="0" y="360" width="800" height="240" fill="#d9b48a"/><circle cx="260" cy="450" r="90" fill="#fff"/><circle cx="260" cy="450" r="56" fill="#f2cc8f"/><circle cx="520" cy="430" r="60" fill="#fff"/><circle cx="520" cy="430" r="40" fill="#6b4a3a"/><rect x="620" y="330" width="60" height="130" rx="12" fill="#f4a259"/>`,
  ),
};

export function showcasePhoto(name: string): string | null {
  const scene = name.replace(/\.svg$/, "");
  const s = Object.hasOwn(SCENES, scene) ? SCENES[scene] : undefined;
  if (!s) return null;
  const body =
    typeof s === "string"
      ? s
      : `<defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${s.sky[0]}"/><stop offset="1" stop-color="${s.sky[1]}"/></linearGradient></defs><rect width="800" height="600" fill="url(#g)"/><rect y="520" width="800" height="80" fill="${s.ground}"/>${s.shapes}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 600" width="800" height="600" preserveAspectRatio="xMidYMid slice">${body}</svg>`;
}
