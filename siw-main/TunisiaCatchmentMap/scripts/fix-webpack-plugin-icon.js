const fs = require("fs");
const path = require("path");

const pluginRoot = path.join(process.cwd(), "node_modules", "powerbi-visuals-webpack-plugin");
const from = path.join(pluginRoot, "templates", "icon.png");
const to = path.join(pluginRoot, "src", "templates", "icon.png");

try {
  if (!fs.existsSync(pluginRoot)) {
    process.exit(0);
  }

  if (!fs.existsSync(from)) {
    console.warn("[postinstall] powerbi-visuals-webpack-plugin template icon was not found.");
    process.exit(0);
  }

  fs.mkdirSync(path.dirname(to), { recursive: true });

  if (!fs.existsSync(to)) {
    fs.copyFileSync(from, to);
    console.log("[postinstall] Patched powerbi-visuals-webpack-plugin icon template path.");
  }
} catch (err) {
  console.warn("[postinstall] Could not patch powerbi-visuals-webpack-plugin:", err.message);
}
