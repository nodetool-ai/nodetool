# nodetool_secret_crypto: the value formats of the `nodetool_secrets` table and
# the master key entry of the OS store (daemon.md D9, Q7). Qt-free. The daemon
# links it without the provider-key backends of nodetool_secrets.
if(TARGET nodetool_secret_crypto)
    return()
endif()

set(_secret_src ${CMAKE_CURRENT_LIST_DIR}/../src)
add_library(nodetool_secret_crypto STATIC
    ${_secret_src}/crypto.cpp
    ${_secret_src}/master_key.cpp)
target_include_directories(nodetool_secret_crypto PUBLIC ${CMAKE_CURRENT_LIST_DIR}/../include)
target_compile_features(nodetool_secret_crypto PUBLIC cxx_std_20)
target_link_libraries(nodetool_secret_crypto PUBLIC nodetool_core)
if(APPLE)
    # CommonCrypto is part of libSystem. The login keychain needs Security.
    target_sources(nodetool_secret_crypto PRIVATE ${_secret_src}/crypto_mac.cpp ${_secret_src}/master_key_mac.cpp)
    target_link_libraries(nodetool_secret_crypto PRIVATE "-framework Security" "-framework CoreFoundation")
else()
    # Windows and Linux reach keytar's entry through account::KeychainStore.
    if(NOT TARGET nodetool_account)
        add_subdirectory(${CMAKE_CURRENT_LIST_DIR}/../../account ${CMAKE_CURRENT_BINARY_DIR}/account EXCLUDE_FROM_ALL)
    endif()
    target_sources(nodetool_secret_crypto PRIVATE ${_secret_src}/master_key_account.cpp)
    target_link_libraries(nodetool_secret_crypto PRIVATE nodetool_account)
    if(WIN32)
        target_sources(nodetool_secret_crypto PRIVATE ${_secret_src}/crypto_win.cpp)
        target_link_libraries(nodetool_secret_crypto PRIVATE bcrypt)
    else()
        find_package(OpenSSL REQUIRED)
        target_sources(nodetool_secret_crypto PRIVATE ${_secret_src}/crypto_openssl.cpp)
        target_link_libraries(nodetool_secret_crypto PRIVATE OpenSSL::Crypto)
    endif()
endif()
if(NOT MSVC)
    target_compile_options(nodetool_secret_crypto PRIVATE -Wall -Wextra)
endif()
