const fs = require('fs');
const path = require('path');

const examplePath = path.join(__dirname, '../wrangler.toml.example');
const targetPath = path.join(__dirname, '../wrangler.toml');

try {
  let config = fs.readFileSync(examplePath, 'utf8');

  // Interpolate KV Namespace ID from environment
  const kvId = process.env.KV_NAMESPACE_ID || '<NAMESPACE_ID>';
  config = config.replace('<NAMESPACE_ID>', kvId);

  fs.writeFileSync(targetPath, config, 'utf8');
  console.log(`Successfully generated wrangler.toml (KV ID: ${kvId})`);
} catch (err) {
  console.error('Error generating wrangler.toml:', err.message);
  process.exit(1);
}
