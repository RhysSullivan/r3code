import "./server";
import { bridge } from "@phone/bridge";
import { SymbolView } from "@app/src/components/ui/AppSymbol.android";
import { preferences, stored } from "./seed";
bridge.SymbolView = SymbolView;
bridge.stored = stored;
bridge.preferences = preferences();
void import("@app/index");
