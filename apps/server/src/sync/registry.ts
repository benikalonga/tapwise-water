import { waterCommands } from '../domain/water';
import type { CommandRegistry } from './engine';

export const registry: CommandRegistry = {
  ...waterCommands,
};
