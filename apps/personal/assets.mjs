import { copyFileSync } from "node:fs";

const dest = new URL("../../out/personal/apps/personal/", import.meta.url);
for (const file of ["web/index.html", "web/style.css"]) {
    copyFileSync(new URL(file, import.meta.url), new URL(file, dest));
}
copyFileSync(new URL("../../assets/icon.ico", import.meta.url), new URL("icon.ico", dest));
