// How a card, a decision or a row asks the app to open a Feature's run, named "<project>/<fid>".
import { createContext } from 'react';

export const OpenRun = createContext<(run: string) => void>(() => undefined);
