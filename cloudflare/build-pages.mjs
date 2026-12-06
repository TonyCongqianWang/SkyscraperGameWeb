import "./build.mjs";
import {mkdir,copyFile} from "node:fs/promises";
await mkdir("functions/api",{recursive:true});
await copyFile("cloudflare/pages/functions/api/[[path]].js","functions/api/[[path]].js");
await copyFile("cloudflare/api.mjs","api.mjs");
