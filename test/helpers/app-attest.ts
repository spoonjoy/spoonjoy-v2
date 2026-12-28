import { appProofText } from "~/lib/app-attest.server";

const text = (value: string) => new TextEncoder().encode(value);
const base64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
const sha256 = async (bytes: Uint8Array) => new Uint8Array(await crypto.subtle.digest("SHA-256", bytes as BufferSource));

/** One half of an ECDSA signature as a DER integer. */
function derInteger(half: Uint8Array): number[] {
  let start = 0;
  while (start < 31 && half[start] === 0) start++;
  const kept = [...(half[start] > 127 ? [0] : []), ...half.slice(start)];
  return [2, kept.length, ...kept];
}

/** A device with an App Attest key, which signs the way Apple's does. */
export async function makeAppAttestDevice(appId = "TEAMID1234.app.spoonjoy") {
  const pair = (await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"])) as CryptoKeyPair;
  const spki = base64(new Uint8Array((await crypto.subtle.exportKey("spki", pair.publicKey)) as ArrayBuffer));
  const keyId = base64(crypto.getRandomValues(new Uint8Array(32)));
  let counter = 0;
  return {
    keyId,
    publicKey: `-----BEGIN PUBLIC KEY-----\n${spki}\n-----END PUBLIC KEY-----`,
    async sign(path: string, body: string, challenge: string): Promise<string> {
      const data = new Uint8Array(37);
      data.set(await sha256(text(appId)));
      new DataView(data.buffer).setInt32(33, ++counter);
      const hash = await sha256(text(await appProofText(challenge, "POST", path, body)));
      const signed = await sha256(new Uint8Array([...data, ...hash]));
      const raw = new Uint8Array(await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, signed as BufferSource));
      const halves = [...derInteger(raw.slice(0, 32)), ...derInteger(raw.slice(32))];
      const signature = [0x30, halves.length, ...halves];
      const assertion = new Uint8Array([
        0xa2, 0x69, ...text("signature"), 0x58, signature.length, ...signature,
        0x71, ...text("authenticatorData"), 0x58, data.length, ...data,
      ]);
      return btoa(JSON.stringify({ key: keyId, challenge, assertion: base64(assertion) }));
    },
  };
}
