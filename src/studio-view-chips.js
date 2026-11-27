// The camera view chips (Front, Right, Top, Iso) and the Perspective or Orthographic pill that sit in the camera panel.
const SHORT_LABELS = Object.freeze({ front: 'Front', right: 'Right', top: 'Top', isometric: 'Iso' });

export function createViewChips({ documentReference, createElement, controller, announce, onPickView = null }) {
  const viewPresetButtons = Object.keys(SHORT_LABELS).map(preset => {
    const button = createElement(documentReference, 'button', { type: 'button', textContent: SHORT_LABELS[preset], dataset: { view: preset } });
    button.addEventListener('click', () => {
      if (onPickView) {
        onPickView(preset);
        return;
      }
      controller.setCameraViewPreset(preset);
      announce(`${SHORT_LABELS[preset]} view`);
    });
    return button;
  });
  const projectionPillButton = createElement(documentReference, 'button', { type: 'button', textContent: 'Perspective', attributes: { 'aria-pressed': 'false' } });
  projectionPillButton.addEventListener('click', () => {
    const camera = controller.toggleCameraProjection();
    announce(camera.projection === 'orthographic' ? 'Orthographic view' : 'Perspective view');
  });
  const viewCubeElement = createElement(
    documentReference,
    'div',
    { className: 'crucible-studio-viewcube', attributes: { role: 'group', 'aria-label': 'Camera view presets' } },
    createElement(documentReference, 'div', { className: 'crucible-studio-viewcube-row' }, ...viewPresetButtons),
    projectionPillButton,
  );
  return { viewPresetButtons, projectionPillButton, viewCubeElement };
}
