// Opening the panel from the click handler, rather than automatically, also gives the
// extension permission to read the page the user clicked on (activeTab).
chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
chrome.action.onClicked.addListener((tab) => chrome.sidePanel.open({ windowId: tab.windowId }));
