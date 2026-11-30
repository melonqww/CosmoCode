"""Isolated factory scene; never installs an addon or saves user preferences."""
import bpy, importlib.util, pathlib, sys, time
root=pathlib.Path(__file__).resolve().parent.parent
stop=root/'tests/.mcp-runtime/blender-stop'
stop.unlink(missing_ok=True)
addon=next((root/'tests/.mcp-runtime/packages/blender/versions').glob('*/blender-addon/addon.py'))
spec=importlib.util.spec_from_file_location('cosmocode_blender_qa',addon)
module=importlib.util.module_from_spec(spec);sys.modules[spec.name]=module;spec.loader.exec_module(module)
module.register()
bpy.context.scene.blendermcp_auto_start_server=False
module._user_stopped_server=True
server=module.BlenderMCPServer(host='127.0.0.1',port=19876)
bpy.types.blendermcp_server=server
server.start()
start=time.monotonic()
def finish():
    if stop.exists() or time.monotonic()-start>180:
        server.stop()
        bpy.ops.wm.quit_blender()
        return None
    return 1.0
bpy.app.timers.register(finish,first_interval=1.0)
print('COSMOCODE_BLENDER_QA_READY',flush=True)
