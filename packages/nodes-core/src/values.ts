import type { NodeDescriptor } from '@nodetool-ai/protocol';

/** One saved node property, before any type check. */
export type PropertyValue = NonNullable<NodeDescriptor['properties']>[string];

export function isText(value: PropertyValue): value is string {
  return typeof value === 'string';
}

export function isBoolean(value: PropertyValue): value is boolean {
  return typeof value === 'boolean';
}

export function isNumber(value: PropertyValue): value is number {
  return typeof value === 'number';
}

/** A model reference object, which may or may not name a model. */
export function isModelReference(value: PropertyValue): value is { readonly id?: PropertyValue } {
  return typeof value === 'object' && value !== null;
}

export function hasModelId(value: PropertyValue): value is { readonly id: PropertyValue } {
  return isModelReference(value) && 'id' in value;
}
