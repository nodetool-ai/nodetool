# Script of the target nodetool_sidecar_bundle (cmake -P). Builds
# packages/sidecar/dist/sidecar.mjs, the provider sidecar of local timelines
# (docs/plans/native-apps/sidecar.md, step T6), with
# `npm run bundle --workspace=packages/sidecar` in the repository root.
#
# Inputs: NT_REPO_ROOT, the repository root, and NT_NPM, the npm program.
# Fails with a clear message when npm, the package or its bundle script is missing.

if(NOT NT_NPM)
    message(FATAL_ERROR "nodetool_sidecar_bundle: npm was not found. Install Node.js and configure the build again.")
endif()
set(_npm "${NT_NPM}")
if(CMAKE_HOST_WIN32 AND NOT _npm MATCHES "\\.(cmd|bat|exe)$" AND EXISTS "${_npm}.cmd")
    set(_npm "${_npm}.cmd")
endif()
set(_package "${NT_REPO_ROOT}/packages/sidecar/package.json")
if(NOT EXISTS "${_package}")
    message(FATAL_ERROR "nodetool_sidecar_bundle: ${_package} is missing. The provider sidecar package is not in this checkout.")
endif()
file(READ "${_package}" _manifest)
string(JSON _bundle ERROR_VARIABLE _missing GET "${_manifest}" scripts bundle)
if(_missing OR _bundle STREQUAL "")
    message(FATAL_ERROR "nodetool_sidecar_bundle: packages/sidecar/package.json has no \"bundle\" script, "
                        "so dist/sidecar.mjs cannot be built.")
endif()
execute_process(
    COMMAND "${_npm}" run bundle --workspace=packages/sidecar
    WORKING_DIRECTORY "${NT_REPO_ROOT}"
    RESULT_VARIABLE _status)
if(NOT _status EQUAL 0)
    message(FATAL_ERROR "nodetool_sidecar_bundle: `npm run bundle --workspace=packages/sidecar` failed (${_status}).")
endif()
if(NOT EXISTS "${NT_REPO_ROOT}/packages/sidecar/dist/sidecar.mjs")
    message(FATAL_ERROR "nodetool_sidecar_bundle: the bundle script made no packages/sidecar/dist/sidecar.mjs.")
endif()
