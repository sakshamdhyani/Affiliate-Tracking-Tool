// The logged-in user, for screens that show less to some roles.
import { createContext, useContext } from 'react';

export const UserContext = createContext(null);
export const useUser = () => useContext(UserContext);
