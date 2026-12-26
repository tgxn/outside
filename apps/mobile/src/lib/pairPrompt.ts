// What the app asks before pairing (app/pair.tsx). The server's address can come from a link or a QR code
// someone else made, and everything the phone records goes there, so it's named in full.

/** scheme://host[:port][/path], with nothing that could pass one host off as another (`good.example@evil.example`). */
const SERVER_RE = /^https?:\/\/[a-z0-9.\-_[\]:]+(\/[a-z0-9.\-_~/]*)?$/i;

/** `url` and `current` as normaliseServer gives them; `current` is the server the phone is paired with, if any. */
export function pairPrompt(url: string, current?: string): { title: string; message: string } {
  if (!SERVER_RE.test(url)) throw new Error("That isn't a valid server address.");
  const sends = "This phone will send its location and everything else you've turned on in Settings to this server.";
  if (!current || current === url) return { title: "Pair with this server?", message: `${url}\n\n${sends}` };
  return {
    title: "Switch to a different server?",
    message: `New: ${url}\nNow: ${current}\n\n${sends} Anything not uploaded yet goes there too.`,
  };
}
