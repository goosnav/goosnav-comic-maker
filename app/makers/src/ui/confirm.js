// The browser dialog owns focus trapping and Escape. Only the accept button
// commits the replacement, including when one editor opens this over another.
export function confirmAction(message, {title = 'Confirm replacement', accept = 'Replace', parent = document.body} = {}) {
  const dialog = document.createElement('dialog');
  dialog.className = 'fw-confirm';
  dialog.setAttribute('aria-label', title);
  dialog.innerHTML = `<header class="titlebar"><h2></h2><button type="button" class="fw-close" aria-label="Close confirmation">×</button></header>
    <form method="dialog"><p></p><footer><button value="cancel" autofocus>Cancel</button><button class="primary" value="accept"></button></footer></form>`;
  dialog.querySelector('h2').textContent = title;
  dialog.querySelector('p').textContent = message;
  dialog.querySelector('[value=accept]').textContent = accept;
  dialog.querySelector('.fw-close').onclick = () => dialog.close('cancel');
  return new Promise(resolve => {
    dialog.addEventListener('close', () => {
      const accepted = dialog.returnValue === 'accept';
      dialog.remove();
      resolve(accepted);
    }, {once: true});
    parent.append(dialog);
    dialog.showModal();
  });
}
