// The marigolds on the home page, drawn pixel by pixel so there's nothing to download.
const FLOWERS = [
    // x, y, radius (as fractions of the height), rotation
    [0.62, 0.42, 0.34, 0.2],
    [0.17, 0.72, 0.21, 1.1],
    [1.04, 0.86, 0.19, 2.0],
];
const RINGS = [
    // size, petals, colour from the outside in
    [1.0, 13, [214, 84, 12]], [0.9, 13, [240, 120, 18]], [0.76, 11, [226, 98, 14]], [0.67, 11, [252, 150, 26]],
    [0.52, 9, [238, 124, 18]], [0.44, 9, [255, 182, 40]], [0.29, 7, [246, 150, 28]], [0.21, 7, [255, 214, 84]],
];

function colourAt(x, y) {
    for (const [fx, fy, radius, turn] of FLOWERS) {
        const dx = x - fx, dy = y - fy;
        const distance = Math.hypot(dx, dy) / radius;
        if (distance > 1.05) continue;
        const angle = Math.atan2(dy, dx) + turn;
        let colour = null;
        RINGS.forEach(([size, petals, rgb], i) => {
            const ruffle = Math.abs(Math.sin((angle + i * 0.4) * petals / 2));
            if (distance < size * (0.86 + 0.14 * Math.sqrt(ruffle))) colour = rgb;
        });
        if (colour) return colour;
    }
    for (const [fx, fy, radius] of FLOWERS) {
        const down = y - fy;
        if (down > 0 && Math.abs(x - fx - 0.05 * Math.sin(down * 5)) < 0.016) return [30, 92, 66];
        for (const [side, at] of [[-1, radius + 0.12], [1, radius + 0.24]]) {
            const u = (x - fx) * side, v = down - at + u * 0.5;
            const half = 0.055 * Math.sin((u / 0.26) * Math.PI);
            if (u > 0 && u < 0.26 && Math.abs(v) < half) return v < 0 ? [62, 146, 96] : [38, 112, 78];
        }
    }
    return y > 0.93 + 0.02 * Math.sin(x * 9) ? [120, 150, 226] : [196, 212, 250];
}

export function drawPicture(width, height) {
    const rgb = new Uint8Array(width * height * 3);
    for (let y = 0, o = 0; y < height; y++) {
        for (let x = 0; x < width; x++, o += 3) rgb.set(colourAt(x / height, y / height), o);
    }
    return { width, height, rgb };
}
