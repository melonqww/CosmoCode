// Small, dedicated browser worker: do not load document, PDF, office or MCP adapters.
import {runAdapterProtocol} from './adapter/protocol.mjs';
import {browserSnapshot} from './adapter/agent-browser.mjs';
await runAdapterProtocol(input=>{
 if(input.action!=='agent_browser_snapshot')throw Error('Unsupported browser worker action.');
 return browserSnapshot(input);
});
