import { afterEach, describe, expect, it, vi } from "vitest";
import { loadFonts } from "~/lib/ouro/testing/fonts";

const LOCAL = 'local("Helvetica"), local("Arial"), local("Liberation Sans"), local("DejaVu Sans")';
const declared: HTMLStyleElement[] = [];

/** Declares a font face in a stylesheet, as an app's stylesheet does, and returns the face the browser lists for it. */
function declareFace(family: string, src: string): FontFace {
  const style = document.createElement("style");
  style.textContent = `@font-face { font-family: "${family}"; src: ${src}; }`;
  document.head.append(style);
  declared.push(style);
  const face = [...document.fonts].find((candidate) => candidate.family.includes(family));
  if (!face) throw new Error(`The browser lists no font face for ${family}`);
  return face;
}

afterEach(() => {
  for (const style of declared.splice(0)) style.remove();
});

describe("loadFonts", () => {
  it("loads a declared font face, which the browser otherwise loads only once text uses it", async () => {
    const face = declareFace("DrainProbe", 'local("Helvetica"), local("Arial"), local("Liberation Sans"), local("DejaVu Sans")');
    expect(face.status).toBe("unloaded");

    await loadFonts();

    expect(face.status).toBe("loaded");
  });

  it("settles a face whose file is missing without rejecting", async () => {
    const face = declareFace("DrainMissing", 'url("/drain-missing/no-such-font.woff2") format("woff2")');

    await expect(loadFonts()).resolves.toBeUndefined();

    expect(face.status).toBe("error");
  });

  it("loads again when a face is still unloaded after a pass", async () => {
    const face = declareFace("DrainSettles", LOCAL);
    const realLoad = face.load.bind(face);
    const load = vi.spyOn(face, "load").mockResolvedValueOnce(face).mockImplementation(realLoad);

    await loadFonts();

    expect(face.status).toBe("loaded");
    expect(load).toHaveBeenCalledTimes(2);
  });

  it("gives up after five passes on a face that never settles", async () => {
    const face = declareFace("DrainStuck", LOCAL);
    const load = vi.spyOn(face, "load").mockResolvedValue(face);

    await loadFonts();

    expect(face.status).toBe("unloaded");
    expect(load).toHaveBeenCalledTimes(5);
  });
});
