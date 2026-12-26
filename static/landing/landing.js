/* Copy button for the self-host Docker command block on the landing page. */
const btn = document.getElementById('lp-copy-btn');
const code = document.getElementById('lp-docker-cmd');

if (btn && code) {
  const label = btn.querySelector('span');
  let timer = 0;
  btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(code.textContent ?? '');
      if (label) label.textContent = 'Copied';
      clearTimeout(timer);
      timer = window.setTimeout(() => {
        if (label) label.textContent = 'Copy';
      }, 1800);
    } catch {
      /* clipboard blocked */
    }
  });
}
