/**
 * Drawn pictures for the sample portfolio, as inline SVG: no stock photos, no licences and
 * no request to another host. Each listing gets a facade and a few interiors in its own
 * colours, so the photo-aware screens look alive without pretending to be real places.
 */
type Palette = readonly [sky: string, wall: string, roof: string, accent: string];

const svg = (body: string): string =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300" preserveAspectRatio="xMidYMid slice">${body}</svg>`,
  )}`;

const rect = (x: number, y: number, w: number, h: number, fill: string, extra = ""): string =>
  `<rect x="${String(x)}" y="${String(y)}" width="${String(w)}" height="${String(h)}" fill="${fill}" ${extra}/>`;

const window = (x: number, y: number, accent: string): string =>
  rect(x, y, 34, 52, "#ffffff", `rx="3"`) +
  rect(x + 4, y + 4, 12, 44, accent, `opacity=".55"`) +
  rect(x + 18, y + 4, 12, 44, accent, `opacity=".4"`);

function facade([sky, wall, roof, accent]: Palette, seed: number): string {
  const kind = seed % 4;
  const sun = `<circle cx="${String(310 - (seed % 3) * 90)}" cy="58" r="24" fill="#fff3c4"/>`;
  const ground = rect(0, 252, 400, 48, roof, `opacity=".28"`);
  const hill = `<path d="M0 252 Q90 ${String(168 + (seed % 5) * 8)} 200 226 T400 206 V252 Z" fill="${accent}" opacity=".22"/>`;
  if (kind === 0)
    return (
      rect(0, 0, 400, 300, sky) +
      sun +
      hill +
      rect(118, 112, 164, 142, wall) +
      `<path d="M104 116 L200 52 L296 116 Z" fill="${roof}"/>` +
      window(140, 138, accent) +
      window(226, 138, accent) +
      rect(183, 184, 34, 70, accent, `rx="16"`) +
      ground
    );
  if (kind === 1)
    return (
      rect(0, 0, 400, 300, sky) +
      sun +
      rect(40, 92, 92, 162, roof, `opacity=".35"`) +
      rect(268, 74, 100, 180, accent, `opacity=".28"`) +
      rect(128, 48, 144, 206, wall) +
      rect(120, 40, 160, 12, roof) +
      [66, 128]
        .map(
          (y) =>
            window(146, y, accent) +
            window(220, y, accent) +
            rect(138, y + 54, 124, 5, roof, `opacity=".7"`),
        )
        .join("") +
      rect(182, 196, 36, 58, accent) +
      ground
    );
  if (kind === 2)
    return (
      rect(0, 0, 400, 300, sky) +
      sun +
      hill +
      rect(70, 140, 190, 112, wall) +
      rect(180, 96, 130, 156, wall) +
      rect(62, 132, 200, 10, roof) +
      rect(172, 88, 146, 10, roof) +
      window(92, 164, accent) +
      window(200, 118, accent) +
      window(256, 118, accent) +
      rect(208, 196, 70, 58, accent, `opacity=".55"`) +
      `<ellipse cx="116" cy="272" rx="92" ry="14" fill="${accent}" opacity=".6"/>` +
      ground
    );
  return (
    rect(0, 0, 400, 300, sky) +
    sun +
    [30, 110, 190, 270]
      .map((x, i) => {
        const h = 150 + ((seed * 7 + i * 13) % 5) * 12;
        const c = [wall, roof, accent, wall][i]!;
        return (
          rect(x, 252 - h, 78, h, c, i === 0 || i === 3 ? "" : `opacity=".8"`) +
          `<path d="M${String(x - 4)} ${String(254 - h)} l43 -30 l43 30 Z" fill="${roof}"/>` +
          window(x + 22, 252 - h + 26, accent) +
          rect(x + 27, 252 - 46, 24, 46, "#ffffff", `opacity=".8" rx="10"`)
        );
      })
      .join("") +
    ground
  );
}

function room([sky, wall, roof, accent]: Palette, which: number): string {
  const floor = rect(0, 214, 400, 86, roof, `opacity=".32"`);
  const pane =
    rect(236, 44, 110, 120, sky) +
    rect(288, 44, 6, 120, "#ffffff") +
    rect(236, 100, 110, 6, "#ffffff");
  if (which === 0)
    return (
      rect(0, 0, 400, 300, wall) +
      pane +
      floor +
      rect(44, 152, 190, 62, accent, `rx="14"`) +
      rect(56, 128, 80, 44, accent, `rx="12" opacity=".75"`) +
      rect(142, 128, 80, 44, accent, `rx="12" opacity=".75"`) +
      `<circle cx="300" cy="222" r="26" fill="${roof}"/><rect x="296" y="222" width="8" height="44" fill="${roof}"/>`
    );
  if (which === 1)
    return (
      rect(0, 0, 400, 300, wall) +
      pane +
      floor +
      rect(36, 112, 186, 34, roof, `rx="8"`) +
      rect(36, 150, 186, 78, "#ffffff", `rx="10"`) +
      rect(36, 184, 186, 44, accent, `rx="8" opacity=".65"`) +
      rect(52, 142, 66, 28, sky, `rx="8"`) +
      rect(140, 142, 66, 28, sky, `rx="8"`)
    );
  if (which === 2)
    return (
      rect(0, 0, 400, 300, wall) +
      rect(0, 172, 400, 14, roof) +
      rect(0, 186, 400, 114, accent, `opacity=".45"`) +
      [30, 120, 210, 300]
        .map((x) => rect(x, 200, 74, 84, "#ffffff", `rx="4" opacity=".7"`))
        .join("") +
      rect(40, 40, 120, 56, accent, `opacity=".55" rx="4"`) +
      rect(240, 34, 90, 100, sky) +
      `<circle cx="200" cy="152" r="18" fill="${roof}"/>`
    );
  return (
    rect(0, 0, 400, 300, sky) +
    `<path d="M0 190 Q120 130 220 176 T400 150 V300 H0 Z" fill="${accent}" opacity=".45"/>` +
    `<path d="M0 226 Q140 186 260 218 T400 206 V300 H0 Z" fill="${accent}" opacity=".7"/>` +
    rect(0, 256, 400, 44, wall) +
    [20, 70, 120, 170, 220, 270, 320, 370].map((x) => rect(x, 236, 6, 44, roof)).join("") +
    rect(0, 232, 400, 8, roof)
  );
}

/** The listing's pictures, cover first. `count` lets a few listings look unfinished on purpose. */
export function samplePhotos(palette: Palette, seed: number, count = 5): string[] {
  const all = [facade(palette, seed), ...[0, 1, 2, 3].map((k) => room(palette, k))];
  return all.slice(0, Math.max(1, Math.min(all.length, count))).map(svg);
}
