# Dependencies and sources of the gpu host capability (src/host/gpu*.cpp).
# Included from CMakeLists.txt, after base-libs.cmake has defined gr_host_image.
#
# The gpu capability runs the WebGPU image nodes' shader modules on
# wgpu-native (cmake/gpu-device.cmake).

# The device, the catalog and texture sharing: cmake/gpu-device.cmake.
include(${CMAKE_CURRENT_LIST_DIR}/gpu-device.cmake)

add_library(gr_host_gpu STATIC src/host/gpu.cpp)
target_include_directories(gr_host_gpu PUBLIC src include)
target_link_libraries(gr_host_gpu PUBLIC gr_host_image gr_gpu_device nlohmann_json::nlohmann_json)

if(NODETOOL_GRAPH_RUNNER_GPU)
  target_sources(gr_host_gpu PRIVATE src/host/gpu_compute.cpp)
  # gpu_compute.cpp includes the kernel loop (src/kernel/task.h), a wake
  # target of the job core.
  target_link_libraries(gr_host_gpu PRIVATE wgpu_native nodetool_jobs)
endif()
