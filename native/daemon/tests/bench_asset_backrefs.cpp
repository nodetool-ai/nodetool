// Standalone comparison of the daemon parser against a candidate in-memory
// reverse index. This deliberately isolates lookup from database and file I/O.
#include "asset_references.h"
#include <chrono>
#include <iostream>
#include <map>
#include <set>
#include <sstream>
#include <iomanip>
#include <stdexcept>

using namespace nodetool::daemon::server::assetmanage;
using Clock = std::chrono::steady_clock;
using Index = std::map<std::string, std::set<int>>;

std::string key(int i) {
    std::ostringstream s;
    s << std::hex << std::setw(32) << std::setfill('0') << i;
    return s.str();
}

int main() {
    for (const int count : {100, 1000, 10000}) {
        std::vector<std::string> docs;
        for (int i = 1; i <= count; ++i) {
            docs.push_back("{\"clips\":[{\"asset_id\":\"" + key(i) + "\"}]}");
        }
        Index index;
        const auto start = Clock::now();
        for (int i = 0; i < count; ++i) {
            for (const auto& id : documentAssetReferences(docs[i])) { index[id].insert(i); }
        }
        const auto built = Clock::now();
        if (index.size() != docs.size()) { throw std::runtime_error("incomplete extraction"); }
        std::vector<std::string> queries;
        for (int i = 0; i < 12; ++i) {
            queries.push_back(key(1 + i * (count - 1) / 11));
            queries.push_back(key(count + i + 1));
        }
        std::vector<bool> expected;
        const auto begin = Clock::now();
        for (const auto& id : queries) {
            AssetReferenceCheck check({id});
            bool found = false;
            for (const auto& doc : docs) {
                if (check.documentReferences(doc)) { found = true; break; }
            }
            expected.push_back(found);
        }
        const auto scanned = Clock::now();
        for (int repeat = 0; repeat < 1000; ++repeat) {
            for (size_t i = 0; i < queries.size(); ++i) {
                if (index.contains(queries[i]) != expected[i]) { throw std::runtime_error("lookup mismatch"); }
            }
        }
        const auto end = Clock::now();
        const auto us = [](auto d) { return std::chrono::duration<double, std::micro>(d).count(); };
        std::cout << count << " documents, build_us=" << us(built-start)
                  << " mean_scan_us=" << us(scanned-begin)/queries.size()
                  << " mean_index_us=" << us(end-scanned)/(1000*queries.size()) << '\n';
    }
}
