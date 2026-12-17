# cmake -DPATCH=<file> -P ApplyPatchOnce.cmake, run in a git checkout.
# Applies the patch unless it is already applied. No shell, so it runs on
# Windows without sh.
find_package(Git REQUIRED)
execute_process(COMMAND "${GIT_EXECUTABLE}" apply --reverse --check "${PATCH}"
                RESULT_VARIABLE applied OUTPUT_QUIET ERROR_QUIET)
if(NOT applied EQUAL 0)
    execute_process(COMMAND "${GIT_EXECUTABLE}" checkout -- . OUTPUT_QUIET ERROR_QUIET)
    execute_process(COMMAND "${GIT_EXECUTABLE}" apply "${PATCH}" RESULT_VARIABLE result)
    if(NOT result EQUAL 0)
        message(FATAL_ERROR "git apply ${PATCH} failed")
    endif()
endif()
