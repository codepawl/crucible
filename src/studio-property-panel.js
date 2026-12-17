import { STUDIO_PROPERTY_SECTION_ICONS } from './studio-icons.js';
import { directionToSunAngles, hexToLinearRgb, linearRgbToHex } from './studio-controller.js';
import {
  MIXED_PROPERTY_LABEL,
  PROPERTY_SUBGROUPS,
  formatPropertyNumber,
  hdriChoiceLabel,
  motionPropertyOf,
  outputAspectOf,
  parsePropertyInput,
  propertyDisplayRange,
  propertyDisplayValue,
  propertyIsEnabled,
  propertyIsVisible,
  propertyNameOf,
  propertySectionsFor,
  propertyStoredValue,
  propertyUnitMark,
  propertyValueText,
} from './studio-properties.js';
import { createPostStepsPanel } from './studio-post-steps-ui.js';

// Vector fields show three decimals at most, so a value such as 46.324 fits the field beside its axis letter.
const VECTOR_DISPLAY_PRECISION = 1000;

// Typed sun angles: azimuth wraps onto 0 to 359, elevation stays between the horizon and straight overhead.
const SUN_AZIMUTH_RANGE = Object.freeze({ minimum: 0, maximum: 359, normalize: degrees => ((Math.round(degrees) % 360) + 360) % 360 });
const SUN_ELEVATION_RANGE = Object.freeze({ minimum: 0, maximum: 90, normalize: degrees => Math.min(90, Math.max(0, Math.round(degrees))) });

// Sunlight colour by height: deep orange at the horizon, warm gold low in the sky, near white from about 45 degrees up.
const SUN_TINT_STOPS = Object.freeze([
  Object.freeze({ elevation: 0, color: [242, 108, 44] }),
  Object.freeze({ elevation: 15, color: [247, 166, 72] }),
  Object.freeze({ elevation: 45, color: [250, 222, 150] }),
  Object.freeze({ elevation: 90, color: [252, 246, 226] }),
]);

/** The CSS colour of the sun at an elevation in degrees, for the sun pad's knob and ray. */
export function sunTintForElevation(elevationDegrees) {
  const elevation = Math.min(90, Math.max(0, elevationDegrees));
  const upperIndex = SUN_TINT_STOPS.findIndex(stop => stop.elevation >= elevation);
  const upper = SUN_TINT_STOPS[Math.max(1, upperIndex)];
  const lower = SUN_TINT_STOPS[Math.max(0, Math.max(1, upperIndex) - 1)];
  const progress = (elevation - lower.elevation) / (upper.elevation - lower.elevation);
  const channels = lower.color.map((channel, index) => Math.round(channel + (upper.color[index] - channel) * progress));
  return `rgb(${channels.join(' ')})`;
}
const DRIVEN_LABEL = 'Animated by a track';

/**
 * One line of a property panel: the label on the left and the control in the value column on the right.
 * `controls` are the elements of the value column, in order; the line is a grid of the label and them.
 */
export function createPropertyLine(documentReference, createElement, label, ...controls) {
  const head = createElement(documentReference, 'div', { className: 'crucible-studio-prop-head' }, createElement(documentReference, 'span', { className: 'crucible-studio-prop-label', textContent: label, title: label }));
  return createElement(documentReference, 'div', { className: 'crucible-studio-prop' }, head, ...controls);
}

/** One property line holding a switch; the caller listens for clicks and sets `aria-checked` (true, false or mixed). */
export function createSwitchLine(documentReference, createElement, label) {
  const knob = createElement(documentReference, 'span', { className: 'crucible-studio-switch-knob', attributes: { 'aria-hidden': 'true' } });
  const button = createElement(documentReference, 'button', {
    type: 'button',
    className: 'crucible-studio-switch',
    attributes: { role: 'switch', 'aria-checked': 'false', 'aria-label': label },
  }, knob);
  return { line: createPropertyLine(documentReference, createElement, label, button), button };
}

/**
 * Draws the property rows of one scene object from the table in studio-properties.js and keeps them in step with the recipe.
 * The panel shows whatever object `resolveKey` names; `sync` re-reads the recipe, so an edit an agent makes shows up there.
 * `builders` are the control builders of studio.js, handed in so both draw the same controls.
 * `groups` ({ isOpen(id, openByDefault), setOpen(id, open) }) remembers which section titles a person folded.
 * `opensFirstGroup` starts the panel's first group open; every other group starts folded.
 * `leadingRows` ({ [sectionId]: element }) puts an element as the first row of that section.
 * `catalogNames` ({ [id]: name }) names the catalog HDRIs a scene may use.
 * `prepareRecipe` loads what a choice needs before it is written (the file of an HDRI), for a row that names a `preparation`.
 */
export function createPropertyPanel({ documentReference, controller, announce, builders, resolveKey, groups, prepareRecipe, opensFirstGroup = false, leadingRows = {}, catalogNames = {}, getLengthUnit = () => 'm', getSettingsLengthUnit = getLengthUnit }) {
  const { createElement, createIcon, createVectorRow, createSunPad } = builders;
  const element = createElement(documentReference, 'div', { className: 'crucible-studio-properties' });
  let shownKind = null;
  let shownLengthUnit = getLengthUnit();
  let controls = new Map();
  let postStepsPanel = null;
  // The last number each clearable row showed, so a cleared row can show it again and a switch can write it back.
  let lastShownNumbers = new Map();

  function currentContext() {
    return { aspect: outputAspectOf(controller.scene?.output), lastValueOf: id => lastShownNumbers.get(id) };
  }

  // Where the patch of each kind goes; every other kind is a light.
  const PATCH_WRITERS = {
    camera: (key, patch) => controller.updateSceneCamera(patch),
    sun: (key, patch) => controller.updateLook({ environment: patch }),
    world: (key, patch) => controller.updateLook({ environment: patch }),
    quality: (key, patch) => controller.updateLook({ environment: patch }),
    effects: (key, patch) => controller.updateLook({ effects: patch }),
    shadow: (key, patch) => controller.updateSceneShadow(patch),
    output: (key, patch) => controller.updateSceneOutput(patch),
  };

  function writePatch(key, kind, patch) {
    const write = PATCH_WRITERS[kind] ?? ((lightKey, lightPatch) => controller.updateSceneLight(lightKey, lightPatch));
    write(key, patch);
  }

  function reportRefusal(error) {
    announce(error);
    sync();
  }

  function writeField(field, value) {
    const key = resolveKey();
    const description = controller.describeSceneObject(key);
    writePatch(key, description.kind, field.write(value, description.source, currentContext()));
  }

  // An edit the recipe refuses (a far plane behind the near one) is told to the person and the controls go back to the recipe.
  function commit(field, value) {
    const preparationPatch = field.preparation ? field.preparation(value) : null;
    if (preparationPatch && value !== null && prepareRecipe) {
      prepareRecipe(preparationPatch).then(() => writeField(field, value)).catch(reportRefusal);
      return;
    }
    try {
      writeField(field, value);
    } catch (error) {
      reportRefusal(error);
    }
  }

  function createDrivenMark() {
    const mark = createElement(documentReference, 'span', {
      className: 'crucible-studio-driven-mark',
      hidden: true,
      title: DRIVEN_LABEL,
      attributes: { role: 'img', 'aria-label': DRIVEN_LABEL },
    }, createIcon(documentReference, 'keyframe'));
    return mark;
  }

  function headOf(container) {
    return container.querySelector('.crucible-studio-prop-head') ?? container.querySelector('.crucible-studio-field-head') ?? container;
  }

  // Every numeric row has the slot, empty when it has no unit, so its digits end at the same place as the rows that do.
  function createUnitMark(field) {
    return createElement(documentReference, 'span', {
      className: 'crucible-studio-prop-unit',
      textContent: propertyUnitMark(field, getLengthUnit()),
      attributes: { 'aria-hidden': 'true' },
    });
  }

  function numberControl(field) {
    const isLength = field.unit === 'm';
    const range = propertyDisplayRange(field, getLengthUnit());
    const input = createElement(documentReference, 'input', {
      type: isLength ? 'text' : 'number',
      ...(isLength ? { dataset: { length: 'true' } } : { min: String(range.min), max: String(range.max), step: String(range.step) }),
      placeholder: field.clearable && field.offValue === undefined ? 'Off' : '',
      attributes: isLength ? { 'aria-label': propertyNameOf(field), inputmode: 'decimal' } : { 'aria-label': propertyNameOf(field) },
    });
    input.addEventListener('change', () => {
      if (input.value === '' && field.clearable) {
        commit(field, null);
        return;
      }
      const parsed = parsePropertyInput(field, input.value, getLengthUnit());
      if (parsed !== null) {
        commit(field, parsed);
      } else if (input.value !== '') {
        sync();
      }
    });
    const unitMark = createUnitMark(field);
    return {
      container: createPropertyLine(documentReference, createElement, field.label, input, unitMark),
      setValue: value => {
        if (value !== null) {
          lastShownNumbers.set(field.id, value);
        }
        const shownValue = value ?? lastShownNumbers.get(field.id) ?? field.offValue ?? null;
        input.value = shownValue === null ? '' : propertyValueText(field, shownValue, getLengthUnit());
      },
      setMixed: mixed => {
        input.dataset.mixed = mixed ? 'true' : 'false';
        input.placeholder = mixed ? MIXED_PROPERTY_LABEL : (field.clearable && field.offValue === undefined ? 'Off' : '');
        if (mixed) input.value = '';
      },
      setDisabled: disabled => {
        input.disabled = disabled;
      },
      setUnit: unit => {
        unitMark.textContent = propertyUnitMark(field, unit);
      },
    };
  }

  // A bounded number: a slim slider with its value beside it on the same line.
  function sliderControl(field) {
    const range = propertyDisplayRange(field, getLengthUnit());
    const output = createElement(documentReference, 'output');
    const input = createElement(documentReference, 'input', {
      type: 'range',
      min: String(range.min),
      max: String(range.max),
      step: String(range.step),
      value: String(range.min),
      attributes: { 'aria-label': propertyNameOf(field) },
    });
    input.addEventListener('input', () => {
      const shown = Number(input.value);
      output.textContent = formatPropertyNumber(shown);
      commit(field, propertyStoredValue(field, shown, getLengthUnit()));
    });
    const unitMark = createUnitMark(field);
    const container = createPropertyLine(documentReference, createElement, field.label, input, output, unitMark);
    return {
      container,
      setValue: value => {
        const unit = getLengthUnit();
        input.value = String(propertyDisplayValue(field, value, unit));
        output.textContent = propertyValueText(field, value, unit);
      },
      setMixed: mixed => {
        container.dataset.mixed = mixed ? 'true' : 'false';
        if (mixed) output.textContent = MIXED_PROPERTY_LABEL;
      },
      setDisabled: disabled => {
        input.disabled = disabled;
      },
      setUnit: unit => {
        unitMark.textContent = propertyUnitMark(field, unit);
        const nextRange = propertyDisplayRange(field, unit);
        input.min = String(nextRange.min);
        input.max = String(nextRange.max);
        input.step = String(nextRange.step);
      },
    };
  }

  function colourControl(field) {
    const input = createElement(documentReference, 'input', { type: 'color', value: '#ffffff', attributes: { 'aria-label': propertyNameOf(field) } });
    input.addEventListener('input', () => commit(field, hexToLinearRgb(input.value)));
    const container = createPropertyLine(documentReference, createElement, field.label, input);
    return {
      container,
      setValue: value => {
        input.value = linearRgbToHex(value);
      },
      setMixed: mixed => {
        container.dataset.mixed = mixed ? 'true' : 'false';
      },
      setDisabled: disabled => {
        input.disabled = disabled;
      },
    };
  }

  // A switch: its knob sits at the right and its track is filled when on, at the left and empty when off.
  function toggleControl(field) {
    const knob = createElement(documentReference, 'span', { className: 'crucible-studio-switch-knob', attributes: { 'aria-hidden': 'true' } });
    const button = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-switch',
      attributes: { role: 'switch', 'aria-checked': 'false', 'aria-label': propertyNameOf(field) },
    }, knob);
    button.addEventListener('click', () => commit(field, button.getAttribute('aria-checked') !== 'true'));
    return {
      container: createPropertyLine(documentReference, createElement, field.label, button),
      setValue: value => button.setAttribute('aria-checked', value ? 'true' : 'false'),
      setMixed: mixed => {
        button.dataset.mixed = mixed ? 'true' : 'false';
        if (mixed) button.setAttribute('aria-checked', 'mixed');
      },
      setDisabled: disabled => {
        button.disabled = disabled;
        button.setAttribute('aria-disabled', disabled ? 'true' : 'false');
      },
    };
  }

  function vectorControl(field) {
    const axisNames = ['x', 'y', 'z'].slice(0, field.axes ?? 3);
    const row = createVectorRow(documentReference, field.label, values => commit(field, values), {
      axisNames,
      accessibleTitle: propertyNameOf(field),
      getLengthUnit: field.unit === 'm' ? getLengthUnit : null,
      onGestureStart: () => controller.beginUndoGroup(),
      onGestureEnd: () => controller.endUndoGroup(),
    });
    return {
      container: row.container,
      setValue: values => row.setValues(values, VECTOR_DISPLAY_PRECISION),
      setMixed: mixed => row.setMixed?.(mixed),
      setDisabled: row.setDisabled,
    };
  }

  // A choice from a short list. A value the list lacks (a catalog file the scene names) shows as a read-only current choice.
  function selectControl(field) {
    const select = createElement(documentReference, 'select', { attributes: { 'aria-label': propertyNameOf(field) } });
    const optionValue = value => (value === null ? '' : value);
    const optionOf = choice => createElement(documentReference, 'option', { value: optionValue(choice.value), textContent: choice.label, ...(choice.title ? { title: choice.title } : {}) });
    const options = field.choices.map(optionOf);
    select.append(...options);
    const relabelInherited = () => field.choices.forEach((choice, index) => {
      if (choice.inheritedLabel) options[index].textContent = choice.inheritedLabel(getSettingsLengthUnit());
    });
    select.addEventListener('change', () => commit(field, select.value === '' ? null : select.value));
    let unlistedOption = null;
    return {
      container: createPropertyLine(documentReference, createElement, field.label, select),
      setValue: value => {
        unlistedOption?.remove();
        unlistedOption = null;
        relabelInherited();
        if (value !== null && !field.choices.some(choice => choice.value === value)) {
          unlistedOption = createElement(documentReference, 'option', { value, textContent: hdriChoiceLabel(value, catalogNames), disabled: true });
          select.append(unlistedOption);
        }
        select.value = optionValue(value);
      },
      setDisabled: disabled => {
        select.disabled = disabled;
      },
    };
  }

  function sunPadControl(field) {
    const pad = createSunPad(documentReference, angles => controller.setSunAngles(angles), {
      onDragStart: () => controller.beginUndoGroup(),
      onDragEnd: () => controller.endUndoGroup(),
    });
    const azimuthField = sunAngleField('Az', 'Azimuth', SUN_AZIMUTH_RANGE, azimuthDegrees => controller.setSunAngles({ azimuthDegrees }));
    const elevationField = sunAngleField('El', 'Elevation', SUN_ELEVATION_RANGE, elevationDegrees => controller.setSunAngles({ elevationDegrees }));
    const readout = createElement(documentReference, 'div', { className: 'crucible-studio-sun-readout' }, azimuthField.element, elevationField.element);
    const control = createElement(documentReference, 'div', { className: 'crucible-studio-sun-control' }, pad.element, readout);
    return {
      container: createPropertyLine(documentReference, createElement, field.label, control),
      setValue: direction => {
        const angles = directionToSunAngles(direction);
        pad.setAngles(angles.azimuthDegrees, angles.elevationDegrees);
        pad.element.style.setProperty('--studio-sun-tint', sunTintForElevation(angles.elevationDegrees));
        azimuthField.show(SUN_AZIMUTH_RANGE.normalize(angles.azimuthDegrees));
        elevationField.show(angles.elevationDegrees);
      },
      setDisabled: disabled => {
        pad.setDisabled(disabled);
        azimuthField.input.disabled = disabled;
        elevationField.input.disabled = disabled;
      },
    };
  }

  // A typed angle beside the pad, for an exact value the drag cannot hit. Enter or leaving the field commits it.
  function sunAngleField(shortLabel, name, range, onCommit) {
    const input = createElement(documentReference, 'input', {
      attributes: { type: 'number', inputmode: 'decimal', step: '1', min: String(range.minimum), max: String(range.maximum), 'aria-label': `Sun ${name.toLowerCase()} in degrees` },
    });
    let shownValue = null;
    input.addEventListener('change', () => {
      const typed = Number(input.value);
      if (input.value.trim() === '' || !Number.isFinite(typed)) {
        input.value = String(shownValue ?? '');
        return;
      }
      onCommit(range.normalize(typed));
    });
    const element = createElement(
      documentReference,
      'label',
      { className: 'crucible-studio-sun-angle' },
      createElement(documentReference, 'span', { textContent: shortLabel, title: name }),
      input,
      createElement(documentReference, 'span', { className: 'crucible-studio-sun-unit', textContent: '°' }),
    );
    return {
      element,
      input,
      show: degrees => {
        shownValue = Math.round(degrees);
        if (documentReference.activeElement !== input) input.value = String(shownValue);
      },
    };
  }

  function textControl(field) {
    const input = createElement(documentReference, 'input', {
      type: 'text',
      placeholder: field.placeholder ?? '',
      attributes: { 'aria-label': propertyNameOf(field) },
    });
    input.addEventListener('change', () => {
      const text = input.value.trim();
      if (text === '' && field.clearable) {
        commit(field, null);
        return;
      }
      commit(field, text);
    });
    return {
      container: createPropertyLine(documentReference, createElement, field.label, input),
      setValue: value => {
        input.value = value == null ? '' : String(value);
      },
      setMixed: mixed => {
        input.dataset.mixed = mixed ? 'true' : 'false';
        input.placeholder = mixed ? MIXED_PROPERTY_LABEL : (field.placeholder ?? '');
        if (mixed) input.value = '';
      },
      setDisabled: disabled => {
        input.disabled = disabled;
      },
    };
  }

  const CONTROL_BUILDERS = { select: selectControl, number: numberControl, slider: sliderControl, colour: colourControl, toggle: toggleControl, vector: vectorControl, sunpad: sunPadControl, text: textControl };

  function buildRow(field) {
    const control = CONTROL_BUILDERS[field.control](field);
    const mark = createDrivenMark();
    headOf(control.container).append(mark);
    control.container.dataset.property = field.id;
    control.container.dataset.control = field.control;
    return { ...control, mark };
  }

  function rebuild(kind) {
    shownKind = kind;
    controls = new Map();
    lastShownNumbers = new Map();
    postStepsPanel = kind === 'effects'
      ? createPostStepsPanel({ documentReference, controller, announce, builders, groups, prepareRecipe })
      : null;
    const sectionElements = propertySectionsFor(kind).map(buildSection);
    if (postStepsPanel) {
      sectionElements.push(postStepsPanel.element);
    }
    element.replaceChildren(...sectionElements);
  }

  function buildSubgroup(sectionId, subgroupId, fields) {
    const groupKey = `${sectionId}.${subgroupId}`;
    const chevron = createIcon(documentReference, 'chevron');
    chevron.setAttribute('class', 'crucible-studio-icon crucible-studio-chevron');
    const title = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-property-subgroup-title',
      attributes: { 'aria-expanded': 'false' },
    }, chevron, createElement(documentReference, 'span', { textContent: PROPERTY_SUBGROUPS[subgroupId] ?? subgroupId }));
    const subgroupRows = createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-property-subgroup-rows', hidden: true },
      ...fields.map(field => {
        const row = buildRow(field);
        controls.set(field.id, { field, ...row });
        return row.container;
      }),
    );
    const container = createElement(
      documentReference,
      'div',
      { className: 'crucible-studio-property-subgroup', dataset: { subgroup: subgroupId, open: 'false' } },
      title,
      subgroupRows,
    );
    const showOpen = open => {
      container.dataset.open = open ? 'true' : 'false';
      title.setAttribute('aria-expanded', open ? 'true' : 'false');
      subgroupRows.hidden = !open;
    };
    showOpen(groups.isOpen(groupKey, false));
    title.addEventListener('click', () => {
      const open = container.dataset.open !== 'true';
      groups.setOpen(groupKey, open);
      showOpen(open);
    });
    return container;
  }

  function buildSection(section, index) {
    const leadingRow = leadingRows[section.id]
      ? (Array.isArray(leadingRows[section.id]) ? leadingRows[section.id] : [leadingRows[section.id]])
      : [];
    const directElements = [];
    const subgroupFields = new Map();
    for (const field of section.fields) {
      if (field.subgroup) {
        const bucket = subgroupFields.get(field.subgroup) ?? [];
        bucket.push(field);
        subgroupFields.set(field.subgroup, bucket);
      } else {
        const row = buildRow(field);
        controls.set(field.id, { field, ...row });
        directElements.push(row.container);
      }
    }
    const subgroupElements = [...subgroupFields.entries()].map(([subgroupId, fields]) => buildSubgroup(section.id, subgroupId, fields));
    const rows = createElement(documentReference, 'div', { className: 'crucible-studio-property-rows' }, ...leadingRow, ...directElements, ...subgroupElements);
    const chevron = createIcon(documentReference, 'chevron');
    chevron.setAttribute('class', 'crucible-studio-icon crucible-studio-chevron');
    const sectionIcon = createIcon(documentReference, STUDIO_PROPERTY_SECTION_ICONS[section.id]);
    sectionIcon.setAttribute('class', 'crucible-studio-icon crucible-studio-section-icon');
    const title = createElement(documentReference, 'button', {
      type: 'button',
      className: 'crucible-studio-property-title',
      attributes: { 'aria-expanded': 'true' },
    }, chevron, sectionIcon, createElement(documentReference, 'span', { textContent: section.title }));
    const container = createElement(documentReference, 'div', { className: 'crucible-studio-property-section', dataset: { section: section.id } }, title, rows);
    const showOpen = open => {
      container.dataset.open = open ? 'true' : 'false';
      title.setAttribute('aria-expanded', open ? 'true' : 'false');
      rows.hidden = !open;
    };
    showOpen(groups.isOpen(section.id, opensFirstGroup && index === 0));
    title.addEventListener('click', () => {
      const open = container.dataset.open !== 'true';
      groups.setOpen(section.id, open);
      showOpen(open);
    });
    return container;
  }

  function sync() {
    const description = controller.describeSceneObject(resolveKey());
    const lengthUnit = getLengthUnit();
    const unitChanged = lengthUnit !== shownLengthUnit;
    shownLengthUnit = lengthUnit;
    if (description.kind !== shownKind) {
      rebuild(description.kind);
    }
    const context = currentContext();
    const mixedFields = description.mixedFields ?? null;
    for (const { field, container, mark, setValue, setMixed, setDisabled, setUnit } of controls.values()) {
      if (unitChanged) {
        setUnit?.(lengthUnit);
      }
      container.hidden = !propertyIsVisible(field, description.source);
      const driven = description.drivenProperties.has(motionPropertyOf(field));
      container.dataset.driven = driven ? 'true' : 'false';
      mark.hidden = !driven;
      const enabled = propertyIsEnabled(field, description.source);
      container.dataset.dimmed = enabled ? 'false' : 'true';
      setDisabled(driven || !enabled);
      if (field.read) {
        setValue(field.read(description.source, context));
      }
      setMixed?.(mixedFields?.has(field.id) ?? false);
    }
    postStepsPanel?.sync();
  }

  return { element, sync };
}
