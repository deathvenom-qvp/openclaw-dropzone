import { createHash } from "node:crypto";
import type { ControlUiHost } from "openclaw/plugin-sdk/control-ui";
const x: NodeJS.Timeout = setTimeout(() => {}, 1);
const h: ControlUiHost | null = null;
console.log(createHash("sha256"), x.unref, h);
