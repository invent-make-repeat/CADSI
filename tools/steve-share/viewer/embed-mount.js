// Mounts a live viewer into a docs page's embed figure (share site only). The figure's static table stays if anything fails.
// <figure data-steve-embed="illumination-view" data-view="illumination-v1" data-dataset=".." data-case="..">
// loads ../embeds/<view>/index.js (copied into the share by publish.py only when its class allows) and calls default(figure, attrs).
for (const figure of document.querySelectorAll('figure[data-steve-embed="illumination-view"][data-view]')) {
  const view = figure.dataset.view;
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(view)) continue;
  import(new URL(`../embeds/${view}/index.js`, location.href).href)
    .then((mod) => { mod.default(figure, { view, dataset: figure.dataset.dataset, case: figure.dataset.case }); figure.dataset.mounted = 'yes'; })
    .catch(() => { figure.dataset.mounted = 'no'; });
}
