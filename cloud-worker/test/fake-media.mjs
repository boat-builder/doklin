// The two bindings the Drive's thumbnails are made with — Images (`IMAGES`)
// and Media Transformations (`MEDIA`) — as small fakes: what they were asked
// is kept, and a test says what Cloudflare answers.
//
// A picture here is text: "IMG <w>x<h>" is one of that size, anything else
// is not one Cloudflare can read (9520). An output is "WEBP <w>x<h>" of the
// size it fits in, padded to `smallBytes` when it is the small one.

const text = async (stream) => new TextDecoder().decode(await new Response(stream).arrayBuffer());
const sizeOf = (said) => {
  const m = /^IMG (\d+)x(\d+)/.exec(said) ?? /^WEBP (\d+)x(\d+)/.exec(said);
  return m ? [Number(m[1]), Number(m[2])] : null;
};
const refusal = (code) => Object.assign(new Error(`Cloudflare refused: ${code}`), { code });
const fit = ([w, h], box) => {
  const k = Math.min(1, box / Math.max(w, h));
  return [Math.round(w * k), Math.round(h * k)];
};

export class FakeImages {
  constructor() {
    /** What each output was asked: `[transform, output]`. */
    this.outputs = [];
    this.infos = 0;
    /** A code every output is refused with, or null. */
    this.refuse = null;
    /** How long the small output is. */
    this.smallBytes = 600;
  }
  async info(stream) {
    this.infos += 1;
    const size = sizeOf(await text(stream));
    if (!size) throw refusal(9412);
    return { format: "image/png", fileSize: 10, width: size[0], height: size[1] };
  }
  input(stream) {
    let transform = {};
    const self = this;
    return {
      transform(t) {
        transform = t;
        return this;
      },
      async output(o) {
        self.outputs.push([transform, o]);
        if (self.refuse !== null) throw refusal(self.refuse);
        const size = sizeOf(await text(stream));
        if (!size) throw refusal(9520);
        const [w, h] = fit(size, transform.width);
        const said = `WEBP ${w}x${h}`;
        const body = transform.width <= 192 ? said.padEnd(self.smallBytes, ".") : said;
        return { image: () => new Response(body).body, contentType: () => o.format, response: () => new Response(body) };
      },
    };
  }
}

export class FakeMedia {
  constructor() {
    this.outputs = [];
    this.refuse = null;
  }
  input(stream) {
    let transform = {};
    const self = this;
    const output = (o) => ({
      async response() {
        self.outputs.push([transform, o]);
        if (self.refuse !== null) throw refusal(self.refuse);
        const size = sizeOf(await text(stream));
        if (!size) throw refusal(9520);
        const [w, h] = fit(size, transform.width);
        return new Response(`IMG ${w}x${h}`, { headers: { "content-type": "image/jpeg" } });
      },
    });
    return {
      transform(t) {
        transform = t;
        return { output };
      },
      output,
    };
  }
}
