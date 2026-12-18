'use strict';

// Keep each editor and its unfinished work mounted when switching makers.
if (document.body.dataset.page === 'main' && !document.body.classList.contains('center-desk')) {
  const nav = document.getElementById('maker-nav');
  const buttons = [...nav.querySelectorAll('button')];
  document.body.classList.add('maker-suite');
  nav.hidden = false;

  function selectMaker(selected) {
    for (const button of buttons) {
      const active = button === selected;
      const panel = document.getElementById(button.getAttribute('aria-controls'));
      button.setAttribute('aria-pressed', String(active));
      panel.hidden = !active;
      if (active && panel.dataset.src && !panel.hasAttribute('src')) panel.src = panel.dataset.src;
    }
    document.getElementById('comic-actions').hidden = selected.dataset.maker !== 'comic';
    document.title = 'Goosnav ' + selected.textContent;
  }
  buttons.forEach((button, index) => {
    button.onclick = () => selectMaker(button);
    button.onkeydown = event => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      event.preventDefault();
      const offset = event.key === 'ArrowLeft' ? -1 : 1;
      const next = buttons[(index + offset + buttons.length) % buttons.length];
      next.focus();
      selectMaker(next);
    };
  });
}
