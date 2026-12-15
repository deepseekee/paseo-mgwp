import { type PluginClientContext, useComposer } from "@getpaseo/plugin/client";
import { Action, Select } from "@getpaseo/plugin/client/ui";
import { suggestions } from "./shared/commands.mjs";

function CommandPicker() {
  const composer = useComposer();
  const options = suggestions(composer.agent.provider, composer.prompt);
  if (!options.length) return null;
  async function complete({value}: {value:string}) {
    composer.setPrompt(value);
    await composer.focus({selection:{start:value.length,end:value.length}});
  }
  if (options.length === 1) {
    return <Action title={options[0].label} icon="Terminal" onPress={() => complete(options[0])} />;
  }
  return <Select title="MGWP 명령" icon="Terminal" options={options} value="" onValueChange={complete} />;
}

export default function contribute(client: PluginClientContext) {
  return client.addComposerItem({id:"mgwp-commands",Component:CommandPicker});
}
