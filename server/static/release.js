// Fetches the latest GitHub release so download links/version numbers stay
// accurate without editing these pages every time a new build goes out.
const REPO = 'afusa/Avalatte';

export async function fetchLatestRelease() {
  const res = await fetch(`https://api.github.com/repos/${REPO}/releases/latest`);
  if (!res.ok) throw new Error(`GitHub API ${res.status}`);
  return res.json();
}

// Releases carry Avalatte.exe plus its Avalatte.exe.sha256 checksum (see
// .github/workflows/release.yml) — the download button must get the exe,
// never the checksum file, whatever order GitHub lists them in.
export function pickDownloadAsset(release) {
  const assets = release.assets || [];
  return (
    assets.find((a) => a.name.toLowerCase() === 'avalatte.exe') ||
    assets.find((a) => /\.zip$/i.test(a.name)) ||
    assets.find((a) => /\.exe$/i.test(a.name)) ||
    null
  );
}

export const RELEASES_URL = `https://github.com/${REPO}/releases`;

// Wires up a "download latest build" button: `btn` gets its href set to the
// release asset (falling back to the releases page on any failure), and
// `versionEl` (optional) gets the tag name.
export async function wireDownloadButton(btn, versionEl) {
  try {
    const release = await fetchLatestRelease();
    const asset = pickDownloadAsset(release);
    btn.href = asset ? asset.browser_download_url : RELEASES_URL;
    if (versionEl) versionEl.textContent = asset ? `${release.tag_name} · ${asset.name}` : release.tag_name;
  } catch {
    btn.href = RELEASES_URL;
    if (versionEl) versionEl.textContent = '';
  }
}
