# Uses ccache for C and C++ compiles when it is installed.
# Set NT_COMPILER_CACHE=OFF to build without it.
option(NT_COMPILER_CACHE "Use ccache when it is installed" ON)
if(NT_COMPILER_CACHE AND NOT CMAKE_CXX_COMPILER_LAUNCHER)
    find_program(NT_CCACHE_PROGRAM ccache)
    if(NT_CCACHE_PROGRAM)
        set(CMAKE_C_COMPILER_LAUNCHER "${NT_CCACHE_PROGRAM}")
        set(CMAKE_CXX_COMPILER_LAUNCHER "${NT_CCACHE_PROGRAM}")
        set(CMAKE_OBJCXX_COMPILER_LAUNCHER "${NT_CCACHE_PROGRAM}")
    endif()
endif()
