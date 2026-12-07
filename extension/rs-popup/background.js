// Opens the live window from a keyboard shortcut, so the toolbar icon is not
// part of the path. Alt+Shift+L by default; Chrome lets you rebind it.
chrome.commands.onCommand.addListener((name) => {
  if (name !== 'open-live') return;
  chrome.windows.create({ url: 'popup.html', type: 'popup', width: 500, height: 470 });
});
