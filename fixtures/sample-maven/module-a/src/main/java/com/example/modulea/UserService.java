package com.example.modulea;

import java.util.ArrayList;
import java.util.List;

public class UserService {

    private final UserRepository userRepository;

    public UserService(UserRepository userRepository) {
        this.userRepository = userRepository;
    }

    // Seeded issue: fetches each user one at a time inside a loop, instead
    // of a single batched findAllById(ids) call — should trip
    // reliability.n-plus-one-query.
    public List<User> getUsers(List<Long> ids) {
        List<User> results = new ArrayList<>();
        for (Long id : ids) {
            results.add(userRepository.findById(id).orElseThrow());
        }
        return results;
    }

    interface UserRepository {
        java.util.Optional<User> findById(Long id);
    }

    static class User {
    }
}
